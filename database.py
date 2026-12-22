import ctypes as c
import ctypes.util
import os
import socket
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path


class DatabaseError(Exception):
    pass


_library = None
_dll_directory = None


@contextmanager
def local_postgres(project_root):
    root = project_root / ".postgres"
    marker = root / "pg-bin.txt"
    host, port = os.getenv("PGHOST"), os.getenv("PGPORT")
    if not marker.is_file() or host not in {"localhost", "127.0.0.1"} or port != "5433":
        yield
        return
    # A running database may have been started by another session.
    try:
        socket.create_connection(("127.0.0.1", int(port)), timeout=1).close()
    except OSError:
        pass
    else:
        yield
        return

    bin_dir = Path(marker.read_text(encoding="utf-8-sig").strip())
    data_dir = root / "dados"
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    log_path = root / "postgres.log"
    with log_path.open("ab") as log:
        postgres = subprocess.Popen(
            [bin_dir / "postgres.exe", "-D", data_dir],
            stdin=subprocess.DEVNULL, stdout=log, stderr=log, creationflags=flags,
        )
        try:
            deadline = time.monotonic() + 15
            while postgres.poll() is None and time.monotonic() < deadline:
                ready = subprocess.run(
                    [bin_dir / "pg_isready.exe", "-q", "-h", "127.0.0.1", "-p", port, "-t", "1"],
                    stdin=subprocess.DEVNULL, timeout=3, creationflags=flags,
                )
                if ready.returncode == 0 and postgres.poll() is None:
                    break
                time.sleep(0.25)
            else:
                raise DatabaseError(f"O PostgreSQL do projeto não iniciou. Consulte {log_path}.")
            yield
        finally:
            if postgres.poll() is None:
                for mode in ("fast", "immediate"):
                    stopped = subprocess.run(
                        [bin_dir / "pg_ctl.exe", "stop", "-D", data_dir, "-m", mode, "-w", "-t", "5"],
                        stdin=subprocess.DEVNULL, stdout=log, stderr=log, creationflags=flags,
                    )
                    if stopped.returncode == 0 or postgres.poll() is not None:
                        break
                if postgres.poll() is None:
                    postgres.terminate()
                postgres.wait(timeout=5)


def load_library():
    global _library, _dll_directory
    if _library:
        return _library
    path = os.environ.get("PGLIBPQ") or ctypes.util.find_library("pq")
    if not path and os.name == "nt":
        installations = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "PostgreSQL"
        candidates = installations.glob("*/bin/libpq.dll")
        path = max(candidates, key=lambda item: int(item.parents[1].name)
                   if item.parents[1].name.isdigit() else 0, default=None)
    if not path:
        raise DatabaseError("Biblioteca libpq não encontrada. Configure PGLIBPQ.")
    if os.name == "nt" and Path(path).is_absolute():
        _dll_directory = os.add_dll_directory(str(Path(path).parent))
    lib = c.CDLL(str(path))
    pointer, string, integer = c.c_void_p, c.c_char_p, c.c_int
    signatures = {
        "PQconnectdb": (pointer, string),
        "PQstatus": (integer, pointer),
        "PQerrorMessage": (string, pointer),
        "PQfinish": (None, pointer),
        "PQexec": (pointer, pointer, string),
        "PQexecParams": (pointer, pointer, string, integer, pointer, c.POINTER(string), pointer, pointer, integer),
        "PQresultStatus": (integer, pointer),
        "PQresultErrorMessage": (string, pointer),
        "PQntuples": (integer, pointer),
        "PQgetvalue": (string, pointer, integer, integer),
        "PQgetisnull": (integer, pointer, integer, integer),
        "PQclear": (None, pointer),
    }
    for name, (result_type, *param_types) in signatures.items():
        function = getattr(lib, name)
        function.restype = result_type
        function.argtypes = param_types
    _library = lib
    return lib


@contextmanager
def connect():
    lib = load_library()
    connection = lib.PQconnectdb(b"")
    if not connection:
        raise DatabaseError("Não foi possível abrir uma conexão PostgreSQL.")
    try:
        if lib.PQstatus(connection) != 0:
            raise DatabaseError(lib.PQerrorMessage(connection).decode("utf-8", errors="replace").strip())
        yield connection
    finally:
        lib.PQfinish(connection)


def query(connection, sql, params=None):
    lib = load_library()
    if params is None:
        result = lib.PQexec(connection, sql.encode())
    else:
        arguments = (c.c_char_p * len(params))(*[
            str(param).encode() if param is not None else None for param in params
        ])
        result = lib.PQexecParams(connection, sql.encode(), len(params), None, arguments, None, None, 0)
    if not result:
        raise DatabaseError(lib.PQerrorMessage(connection).decode("utf-8", errors="replace").strip())
    try:
        if lib.PQresultStatus(result) not in (1, 2):
            raise DatabaseError(lib.PQresultErrorMessage(result).decode("utf-8", errors="replace").strip())
        return [
            None if lib.PQgetisnull(result, index, 0) else lib.PQgetvalue(result, index, 0).decode("utf-8")
            for index in range(lib.PQntuples(result))
        ]
    finally:
        lib.PQclear(result)
