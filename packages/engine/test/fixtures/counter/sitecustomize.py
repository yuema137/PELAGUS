# Counts program starts for tests of resume; loaded by every Python process
# started with this directory on PYTHONPATH and PELAGUS_TEST_COUNTER set.
#
# One line is appended to $PELAGUS_TEST_COUNTER/<invocation path, "/" as ".">
# for each start of a node program: a Python process whose parent does not
# carry the same PELAGUS_ATTEMPT. The program's parent is the engine, which
# carries none; a Python child of the program inherits the token from it and
# is not counted.
import json
import os


def _count():
    counter = os.environ.get("PELAGUS_TEST_COUNTER")
    work = os.environ.get("PELAGUS_WORK")
    token = os.environ.get("PELAGUS_ATTEMPT")
    if not counter or not work or not token:
        return
    try:
        with open(f"/proc/{os.getppid()}/environ", "rb") as f:
            if f"PELAGUS_ATTEMPT={token}".encode() in f.read().split(b"\0"):
                return
    except OSError:
        pass
    invocation = os.path.join(work, "invocation.json")
    if not os.path.exists(invocation):  # a validator or stage program: not a node program
        return
    with open(invocation) as f:
        path = json.load(f)["identity"]["path"]
    with open(os.path.join(counter, path.replace("/", ".")), "a") as f:
        f.write(f"{os.getpid()}\n")


_count()
