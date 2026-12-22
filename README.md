# Sorteio Comercial

Sistema local para sortear um ganhador por rodada entre todos os colaboradores cadastrados. A roleta desacelera até o ganhador e a tela exibe a celebração, o último ganhador com foto e coroa, o ranking acumulado e os últimos 50 sorteios.

## Executar no Windows

Abra o PowerShell na pasta do projeto e execute:

```powershell
.\iniciar.ps1
```

O servidor fica em primeiro plano no terminal e atende em [localhost:3000](http://localhost:3000). Pressione **Ctrl+C** no mesmo terminal para encerrar. Se o comando iniciou a instância PostgreSQL dedicada, ela também é encerrada.

Em **Colaboradores**, adicione os nomes da equipe. Use **Editar** para enviar ou trocar a foto de um perfil. Em **Histórico**, use **Limpar histórico** para apagar os sorteios do banco e zerar o ranking e o trono. O cadastro e as fotos são preservados.

O projeto usa Python 3, a biblioteca `libpq` instalada com o PostgreSQL e arquivos estáticos no navegador. Nome, foto e resultados são gravados no schema `sorteio_comercial`.

## Configuração do PostgreSQL

- A configuração local criada neste projeto usa PostgreSQL em `127.0.0.1:5433`. Os dados ficam na pasta `.postgres\dados`.
- Para configurar outra cópia com uma instância própria, execute `.\preparar-postgres-local.ps1` antes da primeira inicialização.
- Para usar um PostgreSQL que você já administra, configure um arquivo `.env` com base em `.env.example`. Use uma conta com permissão para criar o schema no banco indicado. O comando `py server.py --migrate` aplica `schema.sql`, que também é aplicado na inicialização.

A aplicação atende apenas nesta máquina. O cadastro é compartilhado entre quem usa a aplicação no navegador local.
