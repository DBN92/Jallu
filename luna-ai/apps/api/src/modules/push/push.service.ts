import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import webpush from "web-push";
import type { Db } from "../../lib/db";
import { badRequest } from "../../lib/errors";

export interface PushMessage {
  title: string;
  body: string;
  /** Tela que abre ao tocar no aviso */
  url: string;
  /** Avisos com a mesma etiqueta se substituem no celular */
  tag?: string;
  /** Ícone do aviso (app separado, ex.: /carro/icon-192.png) */
  icon?: string;
}

/** Apps instalados à parte na tela de início (cada um tem a sua inscrição de avisos) */
export type PushApp = "Luna" | "Carro" | "Luiza";
/** O rótulo é “Carro · iPhone”, “Luiza · iPhone” ou só “iPhone” (o app da Luna) */
export const appOfLabel = (label: string | null): PushApp =>
  /^Carro\b/.test(label ?? "")
    ? "Carro"
    : /^Luiza\b/.test(label ?? "")
      ? "Luiza"
      : "Luna";

type Sender = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
) => Promise<unknown>;

/** Só serviços de push dos navegadores (Apple, Google, Mozilla, Microsoft): nada de endereço qualquer */
const PUSH_HOSTS =
  /^https:\/\/([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)\//;

/**
 * Avisos no celular (Web Push do app instalado). As chaves (VAPID) são criadas na primeira vez e
 * ficam em data/vapid.json. O aviso passa pelo serviço de push do próprio celular (Apple/Google),
 * gratuito, só com o texto curto do aviso.
 */
export class PushService {
  private keys: { publicKey: string; privateKey: string };
  private send: Sender;

  constructor(
    private readonly db: Db,
    dataDir: string,
    sender?: Sender,
    /** Endereço https público da Luna (Cloudflare): a Apple exige um remetente válido (https ou e-mail) */
    publicUrl?: string,
    private readonly log: (msg: string) => void = () => {},
  ) {
    // A Apple recusa remetente “@localhost” (erro BadJwtToken); o endereço público da casa serve
    const subject = publicUrl?.startsWith("https://")
      ? new URL(publicUrl).origin
      : "mailto:avisos@luna-assistente.app";
    const file = join(dataDir, "vapid.json");
    if (existsSync(file)) this.keys = JSON.parse(readFileSync(file, "utf8"));
    else {
      this.keys = webpush.generateVAPIDKeys();
      try {
        writeFileSync(file, JSON.stringify(this.keys), { mode: 0o600 });
      } catch {
        /* sem pasta de dados (testes): chaves só na memória */
      }
    }
    this.send =
      sender ??
      ((sub, payload) =>
        webpush.sendNotification(sub, payload, {
          vapidDetails: {
            subject,
            publicKey: this.keys.publicKey,
            privateKey: this.keys.privateKey,
          },
          TTL: 6 * 3600,
          urgency: "high",
        }));
  }

  get publicKey() {
    return this.keys.publicKey;
  }

  async subscribe(
    userId: string,
    sub: { endpoint: string; keys: { p256dh: string; auth: string } },
    label: string | null,
  ) {
    if (!PUSH_HOSTS.test(sub.endpoint))
      throw badRequest("Endereço de notificação não reconhecido.");
    await this.db.pushSubscription.upsert({
      where: { endpoint: sub.endpoint },
      create: {
        userId,
        endpoint: sub.endpoint,
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth,
        label,
      },
      update: { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth, label },
    });
    return { ok: true };
  }

  async unsubscribe(endpoint: string) {
    await this.db.pushSubscription.deleteMany({ where: { endpoint } });
    return { ok: true };
  }

  async count(userId: string) {
    return this.db.pushSubscription.count({ where: { userId } });
  }

  /**
   * Avisos de um app separado (ex.: “Carro”, “Luiza”): vai só para esse app; quem não o instalou
   * recebe no app da Luna. Nunca repete o mesmo aviso nos vários apps do mesmo celular.
   */
  async broadcastPreferring(prefix: PushApp, msg: PushMessage) {
    return this.broadcast(msg, { app: prefix });
  }

  /**
   * Manda para os aparelhos da casa (menos o que pediu, se informado), UM app por pessoa: o app
   * pedido (padrão: o da Luna); sem ele, o da Luna; sem nenhum dos dois, a inscrição mais recente.
   * Antes ia para todas as inscrições — com Luna, Carro e Luiza no mesmo iPhone, chegava 3 vezes.
   * Inscrições vencidas são apagadas.
   */
  async broadcast(
    msg: PushMessage,
    opts: {
      exceptEndpoint?: string;
      userId?: string;
      app?: PushApp;
      onlyEndpoint?: string;
    } = {},
  ) {
    const all = await this.db.pushSubscription.findMany({
      where: opts.userId ? { userId: opts.userId } : {},
      orderBy: { createdAt: "desc" },
    });
    if (opts.onlyEndpoint)
      return this.deliver(
        msg,
        all.filter((s) => s.endpoint === opts.onlyEndpoint),
      );
    const want = opts.app ?? "Luna";
    const byUser = new Map<string, typeof all>();
    for (const s of all)
      byUser.set(s.userId, [...(byUser.get(s.userId) ?? []), s]);
    const subs: typeof all = [];
    for (const list of byUser.values()) {
      const own = list.filter((s) => appOfLabel(s.label) === want);
      const main = list.filter((s) => appOfLabel(s.label) === "Luna");
      subs.push(...(own.length ? own : main.length ? main : list.slice(0, 1)));
    }
    return this.deliver(
      msg,
      subs.filter((s) => s.endpoint !== opts.exceptEndpoint),
    );
  }

  private async deliver(
    msg: PushMessage,
    subs: {
      id: string;
      endpoint: string;
      p256dh: string;
      auth: string;
      label: string | null;
    }[],
  ) {
    let sent = 0;
    const errors: string[] = [];
    await Promise.all(
      subs.map(async (s) => {
        try {
          await this.send(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            JSON.stringify(msg),
          );
          sent++;
        } catch (err) {
          const e = err as {
            statusCode?: number;
            body?: string;
            message?: string;
          };
          const code = e.statusCode;
          const why =
            `${s.label ?? "aparelho"}: ${code ? `${code} ${String(e.body ?? "").slice(0, 120)}` : (e.message ?? "sem conexão")}`.trim();
          errors.push(why);
          this.log(
            `aviso push não entregue (${new URL(s.endpoint).host}) ${why}`,
          );
          if (code === 404 || code === 410)
            await this.db.pushSubscription.deleteMany({ where: { id: s.id } });
        }
      }),
    );
    return { sent, errors };
  }
}
