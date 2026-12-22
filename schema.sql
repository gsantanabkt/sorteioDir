BEGIN;

CREATE SCHEMA IF NOT EXISTS sorteio_comercial;

CREATE TABLE IF NOT EXISTS sorteio_comercial.colaboradores (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nome text NOT NULL CHECK (char_length(btrim(nome)) BETWEEN 1 AND 80),
    foto bytea,
    foto_tipo text CHECK (foto_tipo IN ('image/jpeg', 'image/png', 'image/webp')),
    atualizado_em timestamptz NOT NULL DEFAULT now(),
    CHECK ((foto IS NULL) = (foto_tipo IS NULL)),
    CHECK (octet_length(foto) <= 1500000)
);

CREATE TABLE IF NOT EXISTS sorteio_comercial.sorteios (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    requisicao uuid UNIQUE NOT NULL,
    vencedor_id integer NOT NULL REFERENCES sorteio_comercial.colaboradores (id),
    participantes integer NOT NULL CHECK (participantes > 0),
    realizado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS sorteios_vencedor_idx
    ON sorteio_comercial.sorteios (vencedor_id);

COMMIT;
