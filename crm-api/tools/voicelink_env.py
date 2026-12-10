"""Write the VoiceLink test-call settings into backend/.env on the server.

Run from the repository root on the server, with the host's python3 (standard library only):

    python3 crm-api/tools/voicelink_env.py              # log in to VoiceLink and enable ONE test window
    python3 crm-api/tools/voicelink_env.py --test-off   # close the test window afterwards

The username and password are read at hidden prompts and are not stored; only the access token
VoiceLink returns is written. Nothing secret is printed. Automatic payment recovery is always left
off (PAYMENT_RECOVERY_CALLS_ENABLED=false). The previous file is kept as backend/.env.bak-voicelink.
"""
import argparse
import getpass
import json
import os
import re
import shutil
import sys
import urllib.error
import urllib.request

LOGIN_URL = "https://app.voicelink.co.in/api/v1/auth/login"
MEDIA_URL = "wss://vistaarcrm.duckdns.org/api/v1/payment-recovery-calls/media"


def login(username: str, password: str) -> str:
    request = urllib.request.Request(
        LOGIN_URL, method="POST",
        data=json.dumps({"username": username, "password": password}).encode(),
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            body = json.load(response)
    except urllib.error.HTTPError as exc:
        sys.exit(f"VoiceLink login failed with HTTP {exc.code}. Nothing was changed.")
    except (urllib.error.URLError, ValueError, TimeoutError):
        sys.exit("VoiceLink login could not be completed. Nothing was changed.")
    data = body.get("data") if isinstance(body, dict) else None
    token = (data or {}).get("access_token") if isinstance(data, dict) else None
    if not isinstance(token, str) or not token.strip():
        sys.exit("VoiceLink did not return an access token. Nothing was changed.")
    return token.strip()


def update_env(path: str, values: dict[str, str]) -> None:
    with open(path, encoding="utf-8") as handle:
        lines = handle.read().splitlines()
    pending = dict(values)
    out = []
    for line in lines:
        match = re.match(r"\s*([A-Z0-9_]+)\s*=", line)
        if match and match.group(1) in values:
            key = match.group(1)
            if key in pending:
                out.append(f"{key}={pending.pop(key)}")
            continue  # drop duplicates of a key we manage
        out.append(line)
    out.extend(f"{key}={value}" for key, value in pending.items())
    backup = path + ".bak-voicelink"
    shutil.copy2(path, backup)
    os.chmod(backup, 0o600)
    mode = os.stat(path).st_mode & 0o777
    temp = path + ".tmp-voicelink"
    with open(temp, "w", encoding="utf-8") as handle:
        handle.write("\n".join(out) + "\n")
    os.chmod(temp, mode)
    os.replace(temp, path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--env", default="backend/.env")
    parser.add_argument("--test-off", action="store_true", help="close the test window")
    args = parser.parse_args()
    if not os.path.isfile(args.env):
        sys.exit(f"{args.env} not found. Run this from the repository root (~/vistaar).")

    if args.test_off:
        update_env(args.env, {"PAYMENT_RECOVERY_TEST_CALLS_ENABLED": "false",
                              "PAYMENT_RECOVERY_CALLS_ENABLED": "false"})
        print("Test calls disabled; automatic recovery is off. Recreate crm-api to apply.")
        return

    username = getpass.getpass("VoiceLink username (hidden): ").strip()
    password = getpass.getpass("VoiceLink password (hidden): ")
    did = (input("Outbound DID [919429494740]: ").strip() or "919429494740").lstrip("+")
    if not re.fullmatch(r"[0-9]{10,13}", did):
        sys.exit("The DID should be 10 to 13 digits. Nothing was changed.")
    if not (username and password):
        sys.exit("Username and password are required. Nothing was changed.")
    token = login(username, password)
    update_env(args.env, {
        "VOICELINK_API_TOKEN": token,
        "VOICELINK_PAYMENT_DID": did,
        "VOICELINK_PAYMENT_MEDIA_URL": MEDIA_URL,
        "PAYMENT_RECOVERY_CALLS_ENABLED": "false",
        "PAYMENT_RECOVERY_TEST_CALLS_ENABLED": "true",
    })
    print("Saved VOICELINK_API_TOKEN, VOICELINK_PAYMENT_DID, VOICELINK_PAYMENT_MEDIA_URL; "
          "test calls on, automatic recovery off.")


if __name__ == "__main__":
    main()
