import { WHO_GIRLS, type Lms } from './luiza.who-data';

export type GrowthKind = 'weight' | 'length' | 'head';

/** L, M e S da OMS para a idade (em dias), interpolando entre as linhas da tabela */
export function lmsAt(kind: GrowthKind, day: number): [number, number, number] | null {
  const t = WHO_GIRLS[kind];
  if (day < 0 || day > t[t.length - 1]![0]) return null;
  let i = 0;
  while (i < t.length - 1 && t[i + 1]![0] <= day) i++;
  const a = t[i]!;
  const b: Lms = t[i + 1] ?? a;
  const f = b[0] === a[0] ? 0 : (day - a[0]) / (b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
}

/** Escore z (método LMS da OMS) */
export function zScore(kind: GrowthKind, day: number, x: number): number | null {
  const lms = lmsAt(kind, day);
  if (!lms || !(x > 0)) return null;
  const [L, M, S] = lms;
  return Math.abs(L) < 1e-9 ? Math.log(x / M) / S : (Math.pow(x / M, L) - 1) / (L * S);
}

/** Valor da curva para um escore z (para desenhar as faixas) */
export function valueAtZ(kind: GrowthKind, day: number, z: number): number | null {
  const lms = lmsAt(kind, day);
  if (!lms) return null;
  const [L, M, S] = lms;
  return Math.abs(L) < 1e-9 ? M * Math.exp(S * z) : M * Math.pow(1 + L * S * z, 1 / L);
}

/** Função de distribuição normal (para virar percentil) */
function phi(z: number) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

/** Percentil de 0 a 100 (arredondado; nas pontas, <1 e >99) */
export function percentile(kind: GrowthKind, day: number, x: number): number | null {
  const z = zScore(kind, day, x);
  if (z == null) return null;
  return Math.round(phi(z) * 1000) / 10;
}

/** Curvas para o gráfico: dias e valores dos percentis 3, 15, 50, 85 e 97 até `maxDay` */
export function curves(kind: GrowthKind, maxDay: number) {
  const Z = { p3: -1.881, p15: -1.036, p50: 0, p85: 1.036, p97: 1.881 } as const;
  const days: number[] = [];
  const step = maxDay <= 120 ? 7 : maxDay <= 400 ? 14 : 30;
  for (let d = 0; d <= maxDay; d += step) days.push(d);
  if (days[days.length - 1] !== maxDay) days.push(maxDay);
  const out: Record<keyof typeof Z, number[]> = { p3: [], p15: [], p50: [], p85: [], p97: [] };
  for (const k of Object.keys(Z) as (keyof typeof Z)[]) out[k] = days.map((d) => Math.round((valueAtZ(kind, d, Z[k]) ?? 0) * 100) / 100);
  return { days, ...out };
}

/** Tamanho médio por semana de gestação (referências usuais; só para ilustrar) */
const SIZES: Record<number, [number, number, string]> = {
  24: [0.6, 30, 'uma espiga de milho'],
  25: [0.66, 34, 'uma couve-flor pequena'],
  26: [0.76, 35, 'um pé de alface'],
  27: [0.88, 36, 'uma couve-flor'],
  28: [1.0, 37, 'uma berinjela'],
  29: [1.15, 38, 'uma abóbora pequena'],
  30: [1.3, 39, 'um repolho'],
  31: [1.5, 41, 'um coco'],
  32: [1.7, 42, 'um abacaxi'],
  33: [1.9, 43, 'um abacaxi'],
  34: [2.1, 45, 'um melão'],
  35: [2.4, 46, 'um melão'],
  36: [2.6, 47, 'um mamão'],
  37: [2.9, 48, 'uma acelga'],
  38: [3.1, 49, 'uma abóbora'],
  39: [3.3, 50, 'uma melancia pequena'],
  40: [3.4, 51, 'uma melancia'],
};
export function sizeAt(week: number) {
  const s = SIZES[Math.min(40, week)];
  return s ? { kg: s[0], cm: s[1], like: s[2] } : null;
}
export function tipAt(week: number) {
  if (week < 28) return 'Crescendo e se mexendo cada vez mais.';
  if (week < 34) return 'Está ganhando peso e já reconhece a voz de vocês.';
  if (week < 37) return 'Os pulmões estão amadurecendo. Boa hora de deixar a mala pronta.';
  return 'Já pode chegar a qualquer momento. A mala fica perto da porta.';
}

export type VaccineWho = 'mae' | 'bebe';
export interface VaccineSeed {
  who: VaccineWho;
  name: string;
  /** Bebê: idade em dias em que a dose é indicada */
  ageDays: number | null;
  /** Mãe: a partir de qual semana de gestação */
  fromWeek: number | null;
  note: string | null;
}

const M = (m: number) => Math.round(m * 30.44);
/**
 * Calendário de rotina do SUS (PNI) para a criança e para a gestante. Muda de tempos em tempos:
 * a tela pede para conferir com a caderneta, e cada dose pode ser editada, apagada ou acrescentada.
 */
export const VACCINES_SUS: VaccineSeed[] = [
  { who: 'mae', name: 'dTpa (coqueluche)', ageDays: null, fromWeek: 20, note: 'a cada gestação' },
  { who: 'mae', name: 'Influenza (gripe)', ageDays: null, fromWeek: 0, note: 'na campanha do ano' },
  { who: 'mae', name: 'Hepatite B', ageDays: null, fromWeek: 0, note: 'se o esquema não estiver completo' },
  { who: 'mae', name: 'VSR (bronquiolite)', ageDays: null, fromWeek: 28, note: 'protege a Luiza nos primeiros meses' },
  { who: 'bebe', name: 'BCG', ageDays: 0, fromWeek: null, note: 'dose única, na maternidade' },
  { who: 'bebe', name: 'Hepatite B', ageDays: 0, fromWeek: null, note: 'na maternidade' },
  { who: 'bebe', name: 'Penta, VIP, Pneumo 10 e Rotavírus', ageDays: M(2), fromWeek: null, note: '1ª dose' },
  { who: 'bebe', name: 'Meningocócica C', ageDays: M(3), fromWeek: null, note: '1ª dose' },
  { who: 'bebe', name: 'Penta, VIP, Pneumo 10 e Rotavírus', ageDays: M(4), fromWeek: null, note: '2ª dose' },
  { who: 'bebe', name: 'Meningocócica C', ageDays: M(5), fromWeek: null, note: '2ª dose' },
  { who: 'bebe', name: 'Penta e VIP', ageDays: M(6), fromWeek: null, note: '3ª dose' },
  { who: 'bebe', name: 'Covid-19', ageDays: M(6), fromWeek: null, note: 'esquema de 6 meses (conferir doses)' },
  { who: 'bebe', name: 'Influenza (gripe)', ageDays: M(6), fromWeek: null, note: 'a partir de 6 meses, na campanha' },
  { who: 'bebe', name: 'Febre amarela', ageDays: M(9), fromWeek: null, note: '1ª dose' },
  { who: 'bebe', name: 'Tríplice viral, Pneumo 10 e Meningocócica', ageDays: M(12), fromWeek: null, note: 'reforços de 1 ano' },
  { who: 'bebe', name: 'DTP, VIP, Hepatite A e Tetra viral', ageDays: M(15), fromWeek: null, note: 'reforços de 15 meses' },
  { who: 'bebe', name: 'DTP, Febre amarela e Varicela', ageDays: M(48), fromWeek: null, note: 'reforços de 4 anos' },
];

export type BagGroup = 'luiza' | 'pais' | 'docs';
export const BAG_SEED: [BagGroup, string][] = [
  ['luiza', '6 bodies e 6 mijões (RN e P)'],
  ['luiza', 'Saída da maternidade'],
  ['luiza', 'Manta e cueiro'],
  ['luiza', 'Fraldas RN e lenços'],
  ['luiza', 'Meias, luvas e touca'],
  ['luiza', 'Pomada para assaduras'],
  ['luiza', 'Cadeirinha do carro (bebê conforto)'],
  ['luiza', 'Fraldas de pano'],
  ['pais', 'Camisolas com abertura'],
  ['pais', 'Sutiã de amamentação e absorventes de seio'],
  ['pais', 'Calcinhas pós-parto e absorventes'],
  ['pais', 'Chinelo, roupão e itens de higiene'],
  ['pais', 'Roupa para a saída'],
  ['pais', 'Carregador e roupa do papai'],
  ['pais', 'Lanches e garrafa de água'],
  ['docs', 'RG e cartão do plano'],
  ['docs', 'Cartão da gestante e exames'],
  ['docs', 'Ultrassons'],
  ['docs', 'Plano de parto impresso'],
  ['docs', 'Certidão de casamento (para o registro)'],
];

/** Primeiros dias: o que fazer e até quando (dias depois do nascimento) */
export const FIRST_DAYS: { key: string; name: string; when: string; dueDays: number }[] = [
  { key: 'vac', name: 'BCG e Hepatite B', when: 'ainda na maternidade', dueDays: 2 },
  { key: 'coracao', name: 'Teste do coraçãozinho', when: 'entre 24 e 48 horas, na maternidade', dueDays: 2 },
  { key: 'olhinho', name: 'Teste do olhinho', when: 'na maternidade', dueDays: 3 },
  { key: 'linguinha', name: 'Teste da linguinha', when: 'na maternidade', dueDays: 3 },
  { key: 'pezinho', name: 'Teste do pezinho', when: 'entre o 3º e o 5º dia', dueDays: 5 },
  { key: 'pediatra', name: 'Primeira consulta com o pediatra', when: 'na primeira semana em casa', dueDays: 7 },
  { key: 'certidao', name: 'Certidão de nascimento', when: 'no cartório (já sai com o CPF)', dueDays: 15 },
  { key: 'orelhinha', name: 'Teste da orelhinha', when: 'de preferência no primeiro mês', dueDays: 30 },
  { key: 'plano', name: 'Incluir no plano de saúde', when: 'o plano dá 30 dias do nascimento', dueDays: 30 },
];
