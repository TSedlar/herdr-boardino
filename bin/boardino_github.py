"""Collect explicit Jira PR links and GitHub ticket-key matches."""

import json
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlsplit

KEY = re.compile(r"[A-Z][A-Z0-9_]*-[0-9]+")
PR_URL = re.compile(r"https://github\.com/[\w.-]+/[\w.-]+/pull/[0-9]+(?![\w-])", re.I)


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from strings(item)


def jira_pull_requests(read_issue, key):
    fields = read_issue(key).get("fields") or {}
    return {match.group() for field in ("description", "comment", "issuelinks")
            for value in strings(fields.get(field)) for match in PR_URL.finditer(value)}


def github_pull_requests(key):
    config_file = Path.home() / ".config/boardino/config.json"
    if not config_file.exists():
        config_file = Path.home() / ".claude/herdr/config.json"
    config = json.loads(config_file.read_text()) if config_file.exists() else {}
    owner = config.get("org", "") if isinstance(config, dict) else ""
    if not isinstance(owner, str) or not re.fullmatch(r"[A-Za-z0-9-]+", owner):
        raise RuntimeError('Set "org" in ~/.config/boardino/config.json to search for ticket mentions.')
    result = subprocess.run(
        ["gh", "search", "prs", f'"{key}"', "--owner", owner, "--match", "title,body", "--limit", "30",
         "--json", "url,title,body,state,isDraft,updatedAt", "--sort", "updated"],
        capture_output=True, text=True, timeout=25,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "GitHub search failed.")
    exact_key = re.compile(rf"(?<![A-Z0-9_]){re.escape(key)}(?![A-Z0-9_])", re.I)
    return [row for row in json.loads(result.stdout)
            if exact_key.search((row.get("title") or "") + "\n" + (row.get("body") or ""))]


def pull_requests(key, read_issue):
    if not isinstance(key, str) or not KEY.fullmatch(key):
        raise RuntimeError("A valid Jira issue key is required.")
    errors = {}
    results = {}
    with ThreadPoolExecutor(max_workers=2) as pool:
        requests = {"Jira": pool.submit(jira_pull_requests, read_issue, key),
                    "GitHub": pool.submit(github_pull_requests, key)}
        for source, future in requests.items():
            try:
                results[source] = future.result()
            except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as error:
                errors[source] = str(error)

    matches = {}
    for url in sorted(results.get("Jira", []), key=str.casefold):
        matches[url.lower()] = {"url": url, "linked": True}
    for row in results.get("GitHub", []):
        url = row.get("url") or ""
        if PR_URL.fullmatch(url):
            entry = matches.setdefault(url.lower(), {"url": url, "linked": False})
            entry.update(title=row.get("title"), state="draft" if row.get("isDraft") else row.get("state"),
                         updatedAt=row.get("updatedAt"))
    for entry in matches.values():
        _, owner, repo, _, number = urlsplit(entry["url"]).path.split("/")
        entry.update(repository=f"{owner}/{repo}", number=int(number))
    return {"key": key, "pullRequests": list(matches.values()), "errors": errors}
