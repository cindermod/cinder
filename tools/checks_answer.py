#!/usr/bin/env python3
"""The answer of "checks" when only the description of a pull request changed (.github/workflows/checks.yml).

GitHub asks the newest run of a commit for "checks", also when that run tested nothing because only the description changed.
So that run gives the answer of the full run: the newest one for the same pull request, commit and base branch. That one can
also be newer than this run: when a push and a new description come at nearly the same moment, either can get the lower number.
It waits while that one is going on, and passes only when it ended with success. No such run, no answer or another end: red.
The full runs are known by their name (run-name in checks.yml). Needs gh and a token that may read runs. Standard library only.
"""
import json
import os
import subprocess
import sys
import time

EVERY, FIRST, LONGEST = 60, 5 * 60, 110 * 60      # seconds: between two looks, for the full run to show up, for all of it


def full_run(runs, number, base, head):
    """The newest full run for this pull request, commit and base branch, or None."""
    name = f"#{number} into {base}: "
    found = [r for r in runs if r["head_sha"] == head and r["event"] == "pull_request" and r["display_title"].startswith(name)]
    return max(found, key=lambda r: r["id"], default=None)


def ask(repo, head):
    out = subprocess.run(["gh", "api", f"repos/{repo}/actions/workflows/checks.yml/runs?event=pull_request&head_sha={head}&per_page=100"],
                         stdout=subprocess.PIPE, timeout=60, check=True).stdout
    return json.loads(out)["workflow_runs"]


def answer(look, number, base, head, clock=time.monotonic, sleep=time.sleep):
    """0: the full run ended with success. 1: anything else."""
    began, said = clock(), None
    while True:
        run, why = None, "GitHub gave no list of runs"
        try:
            run = full_run(look(), number, base, head)
            why = "there is no full run for this commit and base branch"
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as e:
            print(f"no list of runs: {type(e).__name__}")
        if run and run["status"] == "completed":
            print(f"The full run {run['id']} ended with: {run['conclusion']}")
            if run["conclusion"] == "success":
                return 0
            print("Once that one has passed (Re-run failed jobs), re-run this one too.")
            return 1
        if run:
            why = f"the full run {run['id']} is still going on"
        if why != said:
            said = why
            print(why, flush=True)
        if clock() - began >= (LONGEST if run else FIRST):
            print("Not waiting any longer. Re-run this one when the full run has ended. If there is none, push again or close and reopen the pull request.")
            return 1
        sleep(EVERY)


if __name__ == "__main__":
    env = os.environ
    sys.exit(answer(lambda: ask(env["GITHUB_REPOSITORY"], env["HEAD_SHA"]), int(env["PR_NUMBER"]), env["GITHUB_BASE_REF"], env["HEAD_SHA"]))
