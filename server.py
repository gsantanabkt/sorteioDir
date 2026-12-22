import base64
import binascii
import json
import mimetypes
import os
import re
import secrets
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from database import DatabaseError, connect, local_postgres, query


ROOT = Path(__file__).resolve().parent
SCHEMA = "sorteio_comercial"
PROFILE = 'id, nome AS name, foto IS NOT NULL AS "hasPhoto", atualizado_em AS version'
DRAW = ('s.id, s.vencedor_id AS "winnerId", s.participantes AS "participantCount", '
        's.realizado_em AS "drawnAt"')
MAX_BODY = 2_020_000
STATIC_FILES = {"/": "index.html", "/app.js": "app.js", "/style.css": "style.css", "/throne.png": "throne.png"}


class RequestError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def load_environment():
    env_path = ROOT / ".env"
    if env_path.is_file():
        for line in env_path.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                os.environ.setdefault(key.strip(), value.strip())
    for key, value in {"PGHOST": "localhost", "PGPORT": "5432", "PGUSER": "postgres", "PGDATABASE": "postgres",
                       "PGCLIENTENCODING": "UTF8", "PGCONNECT_TIMEOUT": "5"}.items():
        os.environ.setdefault(key, value)


def read_state(connection):
    return json.loads(query(connection, f"""
        SELECT json_build_object(
          'people', COALESCE((SELECT json_agg(c ORDER BY c.id) FROM
            (SELECT {PROFILE} FROM {SCHEMA}.colaboradores) c), '[]'),
          'draws', COALESCE((SELECT json_agg(d ORDER BY d.id DESC) FROM
            (SELECT {DRAW} FROM {SCHEMA}.sorteios s ORDER BY id DESC LIMIT 50) d), '[]'),
          'wins', COALESCE((SELECT json_object_agg(vencedor_id, vitorias) FROM
            (SELECT vencedor_id, count(*) AS vitorias FROM {SCHEMA}.sorteios GROUP BY vencedor_id) r), '{{}}'),
          'total', (SELECT count(*) FROM {SCHEMA}.sorteios)
        )
    """)[0])


def parse_photo(photo):
    if photo is None:
        return None, None
    match = re.fullmatch(r"data:(image/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})", photo) if isinstance(photo, str) else None
    if not match:
        raise RequestError("Selecione uma foto JPEG, PNG ou WebP.")
    mime, encoded = match.groups()
    try:
        data = base64.b64decode(encoded, validate=True)
    except binascii.Error as error:
        raise RequestError("A foto é inválida.") from error
    signatures = {
        "image/jpeg": data.startswith(b"\xff\xd8\xff"),
        "image/png": data.startswith(b"\x89PNG\r\n\x1a\n"),
        "image/webp": data.startswith(b"RIFF") and data[8:12] == b"WEBP",
    }
    if len(data) > 1_500_000 or not signatures[mime]:
        raise RequestError("A foto é inválida ou excede 1,5 MB.")
    return data.hex(), mime


def save_person(connection, person_id, data):
    name = " ".join(data["name"].split()) if isinstance(data.get("name"), str) else ""
    if not 1 <= len(name) <= 80 or "\0" in name:
        raise RequestError("Informe um nome de até 80 caracteres.")
    photo, mime = parse_photo(data.get("photo"))
    if person_id is None:
        sql = f"""INSERT INTO {SCHEMA}.colaboradores (nome, foto, foto_tipo)
                  VALUES ($1, decode($2, 'hex'), $3) RETURNING {PROFILE}"""
        args = [name, photo, mime]
    else:
        sql = f"""UPDATE {SCHEMA}.colaboradores SET nome = $1,
                  foto = CASE WHEN $4::boolean THEN decode($2, 'hex') ELSE foto END,
                  foto_tipo = CASE WHEN $4::boolean THEN $3 ELSE foto_tipo END,
                  atualizado_em = clock_timestamp() WHERE id = $5 RETURNING {PROFILE}"""
        args = [name, photo, mime, "photo" in data, person_id]
    result = query(connection, f"WITH saved AS ({sql}) SELECT row_to_json(saved) FROM saved", args)
    if not result:
        raise RequestError("Colaborador não encontrado.", 404)
    return json.loads(result[0])


def register_draw(connection, request_id):
    if not isinstance(request_id, str) or not re.fullmatch(
        r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}", request_id, re.I
    ):
        raise RequestError("Identificador de sorteio inválido.")
    people = [json.loads(row) for row in query(connection, f"""
        SELECT row_to_json(c) FROM (SELECT {PROFILE} FROM {SCHEMA}.colaboradores ORDER BY id) c
    """)]
    if not people:
        raise RequestError("Cadastre pelo menos um colaborador para sortear.", 409)
    result = query(connection, f"""
        WITH inserted AS (
          INSERT INTO {SCHEMA}.sorteios AS s (requisicao, vencedor_id, participantes)
          VALUES ($1, $2, $3) ON CONFLICT (requisicao) DO NOTHING RETURNING {DRAW}
        ) SELECT row_to_json(inserted) FROM inserted
    """, [request_id, secrets.choice(people)["id"], len(people)])
    if not result:
        result = query(connection, f"""
            SELECT row_to_json(d) FROM (SELECT {DRAW} FROM {SCHEMA}.sorteios s WHERE requisicao = $1) d
        """, [request_id])
    return {"draw": json.loads(result[0]), "people": people}


class AppHandler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(15)

    def do_GET(self):
        self.dispatch()

    def do_POST(self):
        self.dispatch()

    def do_PATCH(self):
        self.dispatch()

    def send(self, status, data, content_type="application/json; charset=utf-8"):
        if content_type.startswith("application/json"):
            data = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; "
                         "object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(data)

    def read_json(self):
        if self.headers.get_content_type() != "application/json":
            raise RequestError("Envie os dados em JSON.", 415)
        length = self.headers.get("Content-Length", "")
        if not length.isascii() or not length.isdecimal() or len(length) > 7:
            raise RequestError("Tamanho de requisição inválido.")
        if int(length) > MAX_BODY:
            raise RequestError("A foto excede o limite de tamanho.", 413)
        try:
            data = json.loads(self.rfile.read(int(length)))
        except (ValueError, UnicodeError) as error:
            raise RequestError("Dados inválidos.") from error
        if not isinstance(data, dict):
            raise RequestError("Dados inválidos.")
        return data

    def dispatch(self):
        try:
            if self.headers.get("Host") not in {f"localhost:{self.server.server_port}",
                                                f"127.0.0.1:{self.server.server_port}"}:
                raise RequestError("Use o endereço local do Sorteio Comercial.", 403)
            path = urlsplit(self.path).path
            if self.command == "GET" and path in STATIC_FILES:
                file = ROOT / "public" / STATIC_FILES[path]
                mime = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
                mime = f"{mime}; charset=utf-8" if file.suffix in {".html", ".js", ".css"} else mime
                return self.send(200, file.read_bytes(), mime)
            if path.startswith("/api/"):
                return self.route_api(path)
            raise RequestError("Página não encontrada.", 404)
        except RequestError as error:
            self.send(error.status, {"error": str(error)})
        except FileNotFoundError:
            self.send(404, {"error": "Arquivo não encontrado."})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (DatabaseError, OSError, UnicodeError) as error:
            print(error, file=sys.stderr)
            self.send(500, {"error": "Não foi possível concluir a operação."})

    def route_api(self, path):
        person_match = re.fullmatch(r"/api/people/([1-9][0-9]{0,9})(/photo)?", path)
        person_id = int(person_match[1]) if person_match else None
        if person_id and person_id > 2_147_483_647:
            raise RequestError("Colaborador não encontrado.", 404)
        data = self.read_json() if self.command in ("POST", "PATCH") else None
        with connect() as connection:
            if self.command == "GET" and path == "/api/state":
                return self.send(200, read_state(connection))
            if self.command == "POST" and path == "/api/people":
                return self.send(201, save_person(connection, None, data))
            if self.command == "PATCH" and person_match and not person_match[2]:
                return self.send(200, save_person(connection, person_id, data))
            if self.command == "GET" and person_match and person_match[2]:
                rows = query(connection, f"""
                    SELECT json_build_array(encode(foto, 'hex'), foto_tipo)
                    FROM {SCHEMA}.colaboradores WHERE id = $1 AND foto IS NOT NULL
                """, [person_id])
                if not rows:
                    raise RequestError("Foto não encontrada.", 404)
                photo, mime = json.loads(rows[0])
                return self.send(200, bytes.fromhex(photo), mime)
            if self.command == "POST" and path == "/api/draws":
                return self.send(201, register_draw(connection, data.get("requestId")))
            if self.command == "POST" and path == "/api/draws/reset":
                query(connection, f"TRUNCATE TABLE {SCHEMA}.sorteios")
                return self.send(200, read_state(connection))
        raise RequestError("Página não encontrada.", 404)


if __name__ == "__main__":
    load_environment()
    try:
        with local_postgres(ROOT):
            with connect() as database:
                query(database, (ROOT / "schema.sql").read_text(encoding="utf-8"))
            print("Schema sorteio_comercial disponível.")
            if "--migrate" not in sys.argv:
                port = int(os.environ.get("PORT", 3000))
                with ThreadingHTTPServer(("127.0.0.1", port), AppHandler) as server:
                    print(f"Sorteio Comercial em http://localhost:{port}. Pressione Ctrl+C para encerrar.")
                    server.serve_forever()
    except KeyboardInterrupt:
        print("\nSorteio Comercial encerrado.")
    except (DatabaseError, OSError, ValueError) as error:
        raise SystemExit(f"Falha ao iniciar o Sorteio Comercial. {error}") from error
