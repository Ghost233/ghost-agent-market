"""Prepare explicitly selected Home Repo checkouts for a dispatch snapshot."""
import argparse
from contextlib import ExitStack
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import stat
import sys
import subprocess
from tempfile import TemporaryDirectory


DECLARATION = ".ghswitch"
LOGIN = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?")


def git(repo, *args, missing=False, env=None):
    result = subprocess.run(
        ["git", "-C", str(repo), "-c", "core.fsmonitor=false", *args],
        capture_output=True, text=True, env=env, timeout=15,
    )
    if missing and result.returncode == 1:
        return None
    result.check_returncode()
    return result.stdout


def is_regular(path):
    try:
        return stat.S_ISREG(path.lstat().st_mode)
    except FileNotFoundError:
        return False


def checkout(repo):
    dotgit = repo / ".git"
    if repo.is_symlink() or dotgit.is_symlink() or not dotgit.is_dir():
        raise ValueError("需要真实的主检出目录")
    if not is_regular(dotgit / "config") or os.path.lexists(dotgit / "commondir"):
        raise ValueError("Git 配置必须位于该主检出的 .git 内")
    if git(repo, "rev-parse", "--show-toplevel").rstrip("\n") != str(repo):
        raise ValueError("需要真实的 Git 根目录")
    return dotgit


def account_at(repo):
    path = repo / DECLARATION
    if git(repo, "ls-files", "--", DECLARATION):
        raise ValueError(".ghswitch 已被 Git 跟踪")
    if not os.path.lexists(path):
        return None
    if not is_regular(path) or path.stat().st_size > 41:
        raise ValueError(".ghswitch 必须是包含单个账号名的普通文件")
    account = path.read_text(encoding="utf-8").removesuffix("\n")
    if not LOGIN.fullmatch(account):
        raise ValueError(".ghswitch 必须包含单个有效账号名")
    return account


def config_values(repo, key, *scope):
    output = git(repo, "config", *scope, "--null", "--get-all", key, missing=True)
    return output.split("\0")[:-1] if output is not None else []


def validate_ident(repo, name, email):
    overrides = git(repo, "config", "--show-scope", "--get-regexp",
                    r"^(user|author|committer)\.(name|email)$", missing=True)
    for line in (overrides or "").splitlines():
        scope, _, entry = line.partition("\t")
        key, _, value = entry.partition(" ")
        if scope in ("worktree", "command") and value != (name if key.endswith(".name") else email):
            raise ValueError("有效 Git 作者或提交者存在覆盖")
    for role in ("AUTHOR", "COMMITTER"):
        actual = git(repo, "-c", "user.name=" + name, "-c", "user.email=" + email,
                     "var", "GIT_" + role + "_IDENT")
        if not actual.startswith(f"{name} <{email}> "):
            raise ValueError("有效 Git 作者或提交者存在覆盖")


def generated_config(repo, account, profile, name, email, add_identity):
    """Run the shared configurator in a scratch repo using the effective remote URLs."""
    env = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
    env.pop("GIT_CONFIG_COUNT", None)
    env.pop("GIT_CONFIG_PARAMETERS", None)
    with TemporaryDirectory(prefix="home-local-git-") as directory:
        stage = Path(directory)
        git(stage, "init", "--quiet", "--template=", env=env)
        for remote in git(repo, "remote").splitlines():
            for flags in ([], ["--push"]):
                for url in git(repo, "remote", "get-url", *flags, "--all", remote).splitlines():
                    git(stage, "config", "--local", "--add", "remote.snapshot.url", url, env=env)
        helper = Path(__file__).with_name("configure_local_git.py")
        command = [sys.executable, "-B", str(helper), "--project", str(stage),
                   "--account=" + account, "--profile=" + str(profile),
                   "--name=" + name, "--email=" + email]
        result = subprocess.run(command, capture_output=True, env=env, timeout=30)
        if result.returncode:
            raise ValueError("无法生成 Git 本地配置，请核对 GitHub 远端 URL 和账号")
        keys = git(stage, "config", "--local", "--name-only", "--get-regexp",
                   r"^credential\.", missing=True, env=env)
        scopes = sorted({key[len("credential."):].rsplit(".", 1)[0] for key in (keys or "").splitlines()})
        git(stage, "config", "--local", "--remove-section", "core", env=env)
        if git(stage, "config", "--local", "--get", "remote.snapshot.url", missing=True, env=env) is not None:
            git(stage, "config", "--local", "--remove-section", "remote.snapshot", env=env)
        if not add_identity:
            git(stage, "config", "--local", "--remove-section", "user", env=env)
        values = config_values(stage, "credential.https://github.com.helper", "--local")
        return (stage / ".git/config").read_bytes(), scopes, values[-1] if values else ""


def same_helper(command, profile, expected):
    if command == expected:
        return bool(expected)
    # Alternate spellings can change quoting and argument order, never shell behavior.
    if any(char in command for char in "`$;&|<>()\\\n\r#*?[]~"):
        return False
    try:
        words = shlex.split(command[1:]) if command.startswith("!") else []
    except ValueError:
        return False
    if not words or words.pop(0) not in ("env", "/usr/bin/env"):
        return False
    removed = set()
    while words[:1] == ["-u"] and len(words) >= 2:
        removed.add(words[1])
        del words[:2]
    if (len(words) != 4 or words[2:] != ["auth", "git-credential"]
            or not {"GH_TOKEN", "GITHUB_TOKEN", "GH_DEBUG"} <= removed
            or not words[0].startswith("GH_CONFIG_DIR=")):
        return False
    # Accept quoting/ordering differences for the same pinned executable and profile.
    executable = shutil.which(words[1])
    path = Path(words[0].split("=", 1)[1])
    return (executable is not None and Path(executable).resolve() == Path(shutil.which("gh")).resolve()
            and path.is_absolute() and path.resolve() == profile)


def verify_binding(repo, scopes, account, profile, expected):
    for scope in scopes:
        def effective(key):
            value = git(repo, "config", "--get-urlmatch", "credential." + key, scope, missing=True)
            return value.rstrip("\n") if value is not None else ""

        if effective("username").lower() != account.lower() or not same_helper(effective("helper"), profile, expected):
            raise ValueError("已有 GitHub HTTPS 绑定与 Home Repo 账号不同或不完整")
        helper_key = "credential." + scope + ".helper"
        values = config_values(repo, helper_key, "--local", "--includes")
        if not values:
            values = config_values(repo, "credential.https://github.com.helper", "--local", "--includes")
        if len(values) != 2 or values[0] != "" or not same_helper(values[1], profile, expected):
            raise ValueError("已有 GitHub HTTPS helper 缺少安全重置或账号绑定")


def append_config(old, addition):
    return old + (b"\n" if old and not old.endswith(b"\n") else b"") + addition


def lock_file(stack, path, lock=None):
    if lock is None:
        lock = path.with_name(path.name + ".lock")
    fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    owned = True

    def cleanup():
        if owned:
            lock.unlink(missing_ok=True)

    def install(create=False):
        nonlocal owned
        if create:
            os.link(lock, path)
            lock.unlink()
        else:
            lock.replace(path)
        owned = False

    stack.callback(cleanup)
    return install, stack.enter_context(os.fdopen(fd, "wb"))


def prepare(repo, account, profile, name, email, stack):
    dotgit = checkout(repo)
    config = dotgit / "config"
    config_lock, config_file = lock_file(stack, config)
    current = account_at(repo)
    if current and current.lower() != account.lower():
        raise ValueError("已有 .ghswitch 与 Home Repo 账号不同")
    identity = [config_values(repo, key, "--local", "--includes") for key in ("user.name", "user.email")]
    if any(identity) and identity != [[name], [email]]:
        raise ValueError("已有 Git 本地提交身份不同或不完整")
    validate_ident(repo, name, email)
    generated, scopes, expected = generated_config(repo, account, profile, name, email, not any(identity))
    auth = ""
    if scopes:
        github = r"https://([^/]+@)?github\.com([:/].*)?\."
        auth = git(repo, "config", "--show-scope", "--name-only", "--get-regexp",
                   r"^credential\.(" + github + r")?(helper|username)$", missing=True) or ""
        if any(line.startswith(("worktree\t", "command\t")) for line in auth.splitlines()):
            raise ValueError("有效 GitHub HTTPS 绑定存在 worktree 或命令环境覆盖")
    if any(line.startswith("local\tcredential.https://") for line in auth.splitlines()):
        verify_binding(repo, scopes, account, profile, expected)
        if not any(identity):
            raise ValueError("已有 HTTPS 绑定但缺少 Git 本地提交身份")
        generated = b""
    if generated:
        config_file.write(append_config(config.read_bytes(), generated))
        config_file.close()
    exclude_lock = None
    if git(repo, "check-ignore", "--quiet", "--", DECLARATION, missing=True) is None:
        rule = git(repo, "check-ignore", "--verbose", "--", DECLARATION, missing=True)
        if rule and rule.startswith(".gitignore:"):
            raise ValueError("仓库 .gitignore 的规则会覆盖本地 .ghswitch 忽略规则")
        exclude = dotgit / "info/exclude"
        if exclude.parent.is_symlink() or not exclude.parent.is_dir():
            raise ValueError("Git 本地忽略规则目录无效")
        if os.path.lexists(exclude) and not is_regular(exclude):
            raise ValueError("Git 本地忽略规则必须是普通文件")
        exclude_lock, exclude_file = lock_file(stack, exclude)
        exclude_file.write(append_config(exclude.read_bytes() if exclude.exists() else b"", b"/.ghswitch\n"))
        exclude_file.close()
    declaration_lock = None
    if not current:
        declaration_lock, declaration = lock_file(stack, repo / DECLARATION, dotgit / "home-repo-ghswitch.lock")
        declaration.write((account + "\n").encode("ascii"))
        declaration.close()
    return exclude_lock, config_lock if generated else None, declaration_lock


def run(root, repos):
    # Repository-location overrides cannot redirect Git writes to another checkout.
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_CONFIG", "GIT_PREFIX"):
        os.environ.pop(key, None)
    if not is_regular(root / ".dsh-home-repo"):
        raise ValueError("Home Repo 标记无效")
    checkout(root)
    account = account_at(root)
    if not account or git(root, "check-ignore", "--quiet", "--", DECLARATION, missing=True) is None:
        raise ValueError("Home Repo 根 .ghswitch 必须已被 Git 忽略")
    name, email = (config_values(root, key, "--local") for key in ("user.name", "user.email"))
    if any(len(values) != 1 or not values[0].strip() for values in (name, email)):
        raise ValueError("Home Repo 根缺少明确的 Git 本地姓名或邮箱")
    profile = Path(os.environ.get("GH_CONFIG_DIR", ""))
    if not profile.is_absolute() or profile.name != account or not profile.is_dir():
        raise ValueError("Station 未为 Home Repo 根提供匹配的 gh 账号目录")
    profile = profile.resolve()
    if any(not re.fullmatch(r"[^.\-/\\\x00-\x1f][^/\\\x00-\x1f]*", repo) or repo == "worktrees" for repo in repos):
        raise ValueError("repos 仅接受直属子仓库目录名")
    for key in ("GH_TOKEN", "GITHUB_TOKEN", "GH_DEBUG", "GH_HOST"):
        os.environ.pop(key, None)
    result = subprocess.run(["gh", "api", "--hostname", "github.com", "user", "--jq", ".login"],
                            capture_output=True, text=True, timeout=30)
    if result.returncode or result.stdout.strip().lower() != account.lower():
        raise ValueError("Station gh 登录验证失败或与根 .ghswitch 不一致")
    with ExitStack() as stack:
        plans = []
        for number, name_in_wave in enumerate(sorted(set(repos)), 1):
            repo = root / name_in_wave
            try:
                plans.append((repo, *prepare(repo, account, profile, name[0], email[0], stack)))
            except ValueError as error:
                raise ValueError(f"目标 {number}（{name_in_wave}）：{error}") from None
        for repo, exclude, _, _ in plans:
            if exclude:
                exclude()
            if git(repo, "check-ignore", "--quiet", "--", DECLARATION, missing=True) is None:
                raise ValueError(".ghswitch 的本地忽略规则未生效")
        for _, _, config, declaration in plans:
            if config:
                config()
            if declaration:
                declaration(create=True)


def cancel(_signum, _frame):
    raise InterruptedError("snapshot cancelled")


def main():
    for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, cancel)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("repos", nargs="+")
    args = parser.parse_args()
    try:
        run(args.root, args.repos)
    except UnicodeError:
        parser.exit(2, "Git 账号声明或配置编码无效\n")
    except ValueError as error:
        parser.exit(2, str(error) + "\n")
    except (OSError, subprocess.SubprocessError):
        parser.exit(2, "本地 Git 账号初始化失败，请检查 Git 配置权限、锁和命令运行状态\n")


if __name__ == "__main__":
    main()
