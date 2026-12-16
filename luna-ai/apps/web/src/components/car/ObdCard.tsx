import {
  AlertTriangle,
  BatteryCharging,
  Fuel,
  Gauge,
  Route,
  Thermometer,
} from "lucide-react";
import {
  brl,
  type CarObd,
  type CarObdFuel,
  type CarStatus,
} from "../../stores/car";

const volts = (v: number) =>
  `${v.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
const hm = (iso: string) =>
  new Date(iso).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });

/** “há 4 min”, “há 2 h”, “ontem, 07:42”, “12/12, 07:42” */
export function agoText(iso: string, now = Date.now()) {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  if (min < 6 * 60) return `há ${Math.round(min / 60)} h`;
  const d = new Date(iso);
  const today = new Date(now);
  const yest = new Date(now - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  return same(d, today)
    ? `hoje, ${hm(iso)}`
    : same(d, yest)
      ? `ontem, ${hm(iso)}`
      : `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}, ${hm(iso)}`;
}

/** Bateria parada: 12,6 V = cheia, 12,0 V = fraca (barra de 11,8 a 12,7) */
export function batteryLevel(v: number, running: boolean) {
  if (running) return { pct: 100, cls: "", text: "motor ligado" };
  const pct = Math.max(4, Math.min(100, Math.round(((v - 11.8) / 0.9) * 100)));
  if (v < 12.0) return { pct, cls: "late", text: "fraca · carro desligado" };
  if (v < 12.3) return { pct, cls: "warn", text: "baixa · carro desligado" };
  return { pct, cls: "", text: "boa · carro desligado" };
}

/** Diagnóstico do carro lido pelo adaptador OBD2 (ponte do carro no tablet). Só aparece depois da 1ª leitura. */
export function ObdCard({ st }: { st: CarStatus }) {
  const o = st.obd;
  if (!o?.last) return null;
  const last: CarObd = o.last;
  const full = o.lastFull;
  const bat =
    last.battery != null ? batteryLevel(last.battery, last.running) : null;
  const codes = full
    ? [...new Set([...full.stored, ...full.pending, ...full.permanent])]
    : [];
  const milOn = !!full?.mil?.on;
  return (
    <div
      className="cr-card"
      style={
        milOn || codes.length || o.low
          ? { borderColor: "rgba(251,191,36,.35)" }
          : undefined
      }
    >
      <div className="cr-label">
        Diagnóstico <i>lido {agoText(last.at)} · ponte do tablet</i>
      </div>
      <div className="cr-obd">
        <div className="cr-met">
          <small>Bateria</small>
          <b>
            {last.battery != null ? volts(last.battery) : "—"}
            <em>V</em>
          </b>
          {bat && (
            <span className={`cr-bar ${bat.cls}`}>
              <i style={{ width: `${bat.pct}%` }} />
            </span>
          )}
          <span>
            {bat
              ? o.low
                ? "fraca · carregue ou ande com o carro"
                : bat.text
              : "não informou"}
          </span>
        </div>
        <div className="cr-met">
          <small>Luz de defeito</small>
          <b
            className={`cr-obd-mil ${full ? (milOn ? "late" : codes.length ? "warn" : "ok") : ""}`}
          >
            {full ? (milOn ? "Acesa" : "Apagada") : "—"}
          </b>
          <span>
            {full
              ? codes.length
                ? `${codes.length} código${codes.length > 1 ? "s" : ""}`
                : "nenhum código"
              : "ligue o carro na garagem"}
          </span>
        </div>
      </div>
      {o.fuel && <FuelPart f={o.fuel} />}
      {codes.length > 0 && (
        <div className="cr-row">
          <span className={`cr-ic ${milOn ? "late" : "warn"}`}>
            <AlertTriangle size={16} strokeWidth={1.8} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>{codes.join(", ")}</p>
            <small>pergunte à Luna o que significa · leve a uma oficina</small>
          </span>
          <b className={milOn ? "late" : "warn"}>
            {full!.pending.length && !full!.stored.length
              ? "pendente"
              : "guardado"}
          </b>
        </div>
      )}
      {full?.coolant != null && (
        <div className="cr-row">
          <span className="cr-ic">
            <Thermometer size={16} strokeWidth={1.8} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>Motor</p>
            <small>na última vez ligado ({agoText(full.at)})</small>
          </span>
          <b>{full.coolant} °C</b>
        </div>
      )}
      {full?.batteryEnd != null && full.running && (
        <div className="cr-row">
          <span className="cr-ic">
            <BatteryCharging size={16} strokeWidth={1.8} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>Bateria com o motor ligado</p>
            <small>
              {full.batteryEnd >= 13.6
                ? "alternador carregando"
                : "carga baixa do alternador"}
            </small>
          </span>
          <b className={full.batteryEnd >= 13.6 ? "" : "warn"}>
            {volts(full.batteryEnd)} V
          </b>
        </div>
      )}
    </div>
  );
}

const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const num1 = (v: number) =>
  v.toLocaleString("pt-BR", { maximumFractionDigits: 1 });

/** Tanque: 25 % ou menos = atenção, 12 % ou menos = reserva */
export function fuelLevel(pct: number) {
  return pct <= 12 ? "late" : pct <= 25 ? "warn" : "";
}

/** Combustível pela ponte: tanque agora, última viagem, consumo médio e gasto do mês */
function FuelPart({ f }: { f: CarObdFuel }) {
  if (f.supported === false && !f.now)
    return (
      <div className="cr-row">
        <span className="cr-ic">
          <Fuel size={16} strokeWidth={1.8} />
        </span>
        <span style={{ minWidth: 0 }}>
          <p>Combustível</p>
          <small>
            o carro não informa · registre um tanque cheio que eu calculo
          </small>
        </span>
        <b>—</b>
      </div>
    );
  if (!f.now) return null;
  const n = f.now;
  const level = fuelLevel(n.pct);
  return (
    <>
      <div className="cr-met cr-obd-fuel">
        <small>Combustível no tanque</small>
        <b>
          {n.calc ? "~" : ""}
          {Math.round(n.pct)}
          <em>%</em>
          {n.liters != null && (
            <span className="cr-obd-l">
              {" "}
              · {f.tankEstimated ? "~" : ""}
              {Math.round(n.liters)} L
            </span>
          )}
        </b>
        <span className={`cr-bar ${level}`}>
          <i style={{ width: `${Math.max(3, Math.min(100, n.pct))}%` }} />
        </span>
        <span>
          {n.rangeKm != null ? `dá para uns ${n.rangeKm} km · ` : ""}
          {f.tankL == null ? "informe o tanque em Editar · " : ""}
          {n.calc
            ? `calculado desde o cheio de ${dm(n.calc.from)}`
            : `lido ${agoText(n.at)}`}
        </span>
      </div>
      {f.lastTrip && (
        <div className="cr-row">
          <span className="cr-ic">
            <Route size={16} strokeWidth={1.8} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>Última viagem</p>
            <small>
              {agoText(f.lastTrip.at)} · {num1(f.lastTrip.km)} km
            </small>
          </span>
          <b>
            {f.lastTrip.liters == null
              ? "abasteceu"
              : `${num1(f.lastTrip.liters)} L${f.lastTrip.cost != null ? ` · ${brl(f.lastTrip.cost)}` : ""}`}
          </b>
        </div>
      )}
      {f.supported !== false && (
        <div className="cr-row">
          <span className="cr-ic">
            <Gauge size={16} strokeWidth={1.8} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>Consumo pela ponte</p>
            <small>
              {f.avg.kmL != null
                ? `média dos últimos ${num1(f.avg.km)} km`
                : `juntando dados · ${num1(f.avg.km)} de 100 km`}
            </small>
          </span>
          <b>{f.avg.kmL != null ? `${num1(f.avg.kmL)} km/L` : "—"}</b>
        </div>
      )}
      {f.month && (
        <div className="cr-row">
          <span className="cr-ic">
            <Fuel size={16} strokeWidth={1.8} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>Combustível no mês</p>
            <small>
              {f.month.via === "ponte"
                ? `${num1(f.month.km ?? 0)} km rodados · medido pela ponte`
                : "pelos abastecimentos"}
            </small>
          </span>
          <b>{brl(f.month.cost)}</b>
        </div>
      )}
    </>
  );
}
