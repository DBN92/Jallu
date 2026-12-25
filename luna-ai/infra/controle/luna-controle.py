#!/usr/bin/python3 -I
"""Liga e desliga os serviços Docker do servidor a pedido da Luna.

A Luna roda sem privilégios. Este ajudante roda como root, escuta só num socket local e aceita apenas
"listar" e "ligar/desligar" dos serviços da lista abaixo: nunca recebe comando nem nome de container.
Uma linha JSON por conexão: {"op":"list"} ou {"op":"set","id":"immich","on":false,"by":"Dan"}.
"""
import json, os, pwd, socket, struct, subprocess, sys, threading, time

SOCK = os.environ.get("CONTROLE_SOCK", "/run/luna-controle/controle.sock")
ESTADO = os.environ.get("CONTROLE_ESTADO", "/DATA/AppData/luna-controle/estado.json")
DOCKER = os.environ.get("CONTROLE_DOCKER", "/usr/bin/docker")
USUARIO = os.environ.get("CONTROLE_USUARIO", "luna")
ESPERA_BANCO = float(os.environ.get("CONTROLE_ESPERA_BANCO", "60"))

# id = projeto do docker compose. nivel: normal | forte (confirmação reforçada) | fixo (só mostra)
CATALOGO = [
    {"id": "homeassistant", "nome": "Home Assistant", "emoji": "🏠", "aviso": "A Luna perde os aparelhos da casa que passam por ele."},
    {"id": "immich", "nome": "Immich (fotos)", "emoji": "🖼"},
    {"id": "smartwaiter", "nome": "SmartWaiter AI", "emoji": "🍽", "fora": ["webcam"], "sistema": "SmartWaiter AI"},
    {"id": "petdia", "nome": "PetDia", "emoji": "🐾", "sistema": "PetDia"},
    {"id": "business-os-hub", "nome": "WorkOps Suite", "emoji": "💼", "sistema": "WorkOps Suite"},
    {"id": "freellmapi", "nome": "FreeLLMAPI", "emoji": "🧠", "aviso": "Os dois Zima Chats param de responder sem ele.", "sistema": "FreeLLMAPI"},
    {"id": "zimachat", "nome": "Zima Chat", "emoji": "💬", "sistema": "Zima Chat"},
    {"id": "zimachat-esposa", "nome": "Zima Chat (esposa)", "emoji": "💜", "sistema": "Zima Chat (esposa)"},
    {"id": "stremio", "nome": "Stremio", "emoji": "🎬"},
    {"id": "big-bear-filebrowser-quantum", "nome": "FileBrowser", "emoji": "📁"},
    {"id": "openspeedtest", "nome": "OpenSpeedTest", "emoji": "🚀"},
    {"id": "uptime-kuma", "nome": "Uptime Kuma", "emoji": "📡", "aviso": "Os avisos de queda dele param.", "sistema": "Uptime Kuma"},
    {"id": "zima-term-src", "nome": "Terminal web", "emoji": "⌨"},
    {"id": "beemash", "nome": "BeeMash", "emoji": "🐝", "nivel": "forte", "aviso": "Está em produção: o site e os agentes saem do ar, e os backups param.", "sistema": "BeeMash"},
    {"id": "vaultwarden", "nome": "Vaultwarden (senhas)", "emoji": "🔐", "nivel": "forte", "aviso": "O cofre de senhas para de sincronizar e o backup diário também para."},
    {"id": "tailscale", "nome": "Tailscale", "emoji": "🔗", "nivel": "fixo", "container": "tailscale", "aviso": "Sem ele você perde o acesso de fora de casa."},
    {"id": "adguard-home", "nome": "AdGuard", "emoji": "🛡", "nivel": "fixo", "aviso": "É o DNS da casa: sem ele a internet pode parar."},
]
POR_ID = {c["id"]: c for c in CATALOGO}
BANCOS = {"db", "database", "redis"}

trava = threading.Lock()
ocupado = {}  # id -> "ligando" | "desligando"
erros = {}    # id -> texto do último erro


def docker(*args, timeout=60):
    r = subprocess.run([DOCKER, *args], capture_output=True, text=True, timeout=timeout)
    if r.returncode:
        raise RuntimeError((r.stderr.strip().splitlines() or ["docker falhou"])[-1][:200])
    return r.stdout


def containers():
    """Todos os containers agrupados por serviço do catálogo."""
    fmt = '{{.Names}}\t{{.State}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}'
    grupos = {c["id"]: [] for c in CATALOGO}
    for linha in docker("ps", "-a", "--format", fmt, timeout=20).splitlines():
        nome, estado, projeto, servico = (linha.split("\t") + [""] * 4)[:4]
        for c in CATALOGO:
            meu = nome == c["container"] if "container" in c else projeto == c["id"]
            if meu and servico not in c.get("fora", []):
                grupos[c["id"]].append({"nome": nome, "estado": estado, "servico": servico})
    return grupos


def ler_estado():
    try:
        with open(ESTADO, encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def gravar_estado(sid, on, por):
    with trava:
        d = ler_estado()
        d[sid] = {"on": on, "por": por, "em": int(time.time() * 1000)}
        tmp = ESTADO + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, indent=2)
        os.replace(tmp, ESTADO)


def listar():
    grupos, estado = containers(), ler_estado()
    itens = []
    for c in CATALOGO:
        g = grupos[c["id"]]
        if not g:
            continue
        rodando = sum(x["estado"] == "running" for x in g)
        situacao = "ligado" if rodando == len(g) else "desligado" if rodando == 0 else "parcial"
        ultimo = estado.get(c["id"])
        itens.append({
            "id": c["id"], "name": c["nome"], "emoji": c["emoji"], "level": c.get("nivel", "normal"),
            "warning": c.get("aviso"), "system": c.get("sistema"),
            "state": ocupado.get(c["id"], situacao), "running": rodando, "total": len(g),
            "error": erros.get(c["id"]),
            "last": {"on": ultimo["on"], "by": ultimo["por"], "at": ultimo["em"]} if ultimo else None,
        })
    return itens


def esperar_bancos(nomes):
    fim = time.time() + ESPERA_BANCO
    while nomes and time.time() < fim:
        saida = docker("inspect", "--format", "{{if .State.Health}}{{.State.Health.Status}}{{else}}ok{{end}}", *nomes, timeout=20)
        if all(s in ("ok", "healthy") for s in saida.split()):
            return
        time.sleep(2)


def executar(sid, on, grupo):
    try:
        bancos = [x["nome"] for x in grupo if x["servico"] in BANCOS]
        # O atualizador (BeeMash) recria containers: é o primeiro a parar e o último a subir
        atual = [x["nome"] for x in grupo if x["servico"] == "atualizador"]
        resto = [x["nome"] for x in grupo if x["nome"] not in bancos and x["nome"] not in atual]
        # unless-stopped: volta sozinho após queda de energia, menos o que foi desligado aqui
        # (com "always" o Docker religaria no boot o que foi desligado)
        docker("update", "--restart", "unless-stopped", *bancos, *resto, *atual)
        if on:
            for parte in (bancos, resto, atual):
                if parte:
                    docker("start", *parte, timeout=180)
                if parte is bancos:
                    esperar_bancos(bancos)
        else:
            for parte in (atual, resto, bancos):
                if parte:
                    docker("stop", "-t", "30", *parte, timeout=40 * len(parte) + 30)
        erros.pop(sid, None)
    except Exception as e:
        erros[sid] = str(e)[:200]
        print(f"{sid}: erro: {e}", flush=True)
    finally:
        with trava:
            ocupado.pop(sid, None)


def mudar(req):
    sid, on = req.get("id"), req.get("on")
    c = POR_ID.get(sid) if isinstance(sid, str) else None
    if not c or not isinstance(on, bool):
        return {"ok": False, "code": "invalido", "error": "Serviço desconhecido."}
    if c.get("nivel") == "fixo":
        return {"ok": False, "code": "fixo", "error": "Este serviço não pode ser desligado por aqui."}
    grupo = containers()[sid]
    if not grupo:
        return {"ok": False, "code": "invalido", "error": "Serviço não encontrado no servidor."}
    with trava:
        if sid in ocupado:
            return {"ok": False, "code": "ocupado", "error": "Ainda estou terminando a mudança anterior."}
        ocupado[sid] = "ligando" if on else "desligando"
    por = str(req.get("by") or "?")[:40]
    try:
        gravar_estado(sid, on, por)
        print(f"{sid}: {'ligar' if on else 'desligar'} (por {por!r})", flush=True)
        threading.Thread(target=executar, args=(sid, on, grupo), daemon=False).start()
    except Exception:
        with trava:
            ocupado.pop(sid, None)
        raise
    return {"ok": True}


def atender(con, permitidos):
    with con:
        con.settimeout(5)
        try:
            _, uid, _ = struct.unpack("3i", con.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            if uid not in permitidos:
                return
            dados = b""
            while not dados.endswith(b"\n") and len(dados) < 4096:
                parte = con.recv(4096)
                if not parte:
                    break
                dados += parte
            req = json.loads(dados)
            op = req.get("op") if isinstance(req, dict) else None
            if op == "list":
                resp = {"ok": True, "items": listar()}
            elif op == "set":
                resp = mudar(req)
            else:
                resp = {"ok": False, "code": "invalido", "error": "Pedido inválido."}
        except Exception as e:
            print(f"pedido falhou: {e}", flush=True)
            resp = {"ok": False, "code": "falha", "error": "Não consegui falar com o Docker."}
        try:
            con.sendall(json.dumps(resp, ensure_ascii=False).encode() + b"\n")
        except OSError:
            pass


def main():
    u = pwd.getpwnam(USUARIO)
    if os.path.exists(SOCK):
        os.unlink(SOCK)
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    os.umask(0o177)
    s.bind(SOCK)
    os.umask(0o077)
    if os.geteuid() == 0:
        os.chown(SOCK, 0, u.pw_gid)
    os.chmod(SOCK, 0o660)
    s.listen(16)
    print("pronto", flush=True)
    while True:
        con, _ = s.accept()
        threading.Thread(target=atender, args=(con, {0, u.pw_uid}), daemon=True).start()


if __name__ == "__main__":
    sys.exit(main())
