import type { ActionResult, Coordinates, DeviceDto } from "@luna/shared";
import { AppError } from "../../lib/errors";
import type { DevicesService, Actor } from "../devices/devices.service";
import type { WeatherService } from "../weather/weather.service";
import { WeatherService as WS } from "../weather/weather.service";
import type { MemoryService } from "../memory/memory.service";
import type { SettingsService } from "../settings/settings.service";
import type { AutomationsService } from "../automations/automations.service";
import type { ToolDefinition } from "./types";
import type { ServerInfoService } from "../server/server-info.service";
import type { FilesService } from "../files/files.service";
import type { SystemsService } from "../systems/systems.service";
import type { FacesService } from "../faces/faces.service";
import type { CarService } from "../car/car.service";
import { compareFuel } from "../car/car.fuel";
import type { LuizaService } from "../luiza/luiza.service";
import type { VacuumWater } from "../devices/vacuum-water";
import type { BackupWatch } from "../server/backup-watch";

export interface ToolContext {
  userId: string;
  source: Actor["source"];
  /** Coordenadas efêmeras enviadas pelo navegador (não persistidas). */
  location?: Coordinates;
  /** Provedor em nuvem? Se sim, reduzimos dados pessoais nos resultados. */
  cloud: boolean;
}

export interface ToolOutcome {
  output: Record<string, unknown>;
  action?: ActionResult;
}

/** Consultas do servidor (só leitura), ligadas depois de criar os serviços */
export interface ServerTools {
  info: ServerInfoService;
  files: FilesService;
  systems: SystemsService;
  faces?: FacesService;
  backup?: BackupWatch;
}

const CATEGORY_ENUM = [
  "lighting",
  "switches",
  "outlets",
  "sensors",
  "climate",
  "vacuum",
  "other",
];
const VACUUM_COMMANDS = [
  "start",
  "pause",
  "stop",
  "return_to_base",
  "locate",
  "set_fan_speed",
] as const;

/** Lista FECHADA de funções que a IA pode chamar. Não existe ferramenta genérica de serviço/shell. */
export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "list_devices",
    description:
      "Lista dispositivos reais da casa (Home Assistant) com estado atual. Use para responder quais luzes estão ligadas, etc.",
    parameters: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: CATEGORY_ENUM,
          description: "Filtra por categoria (lighting = luzes)",
        },
        only_on: {
          type: "boolean",
          description: "Somente dispositivos ligados",
        },
      },
    },
  },
  {
    name: "get_device_state",
    description:
      'Consulta o estado de um dispositivo ou sensor pelo nome falado pelo usuário (ex.: "luz da sala", "temperatura do quarto").',
    parameters: {
      type: "object",
      properties: {
        device: {
          type: "string",
          description: "Nome do dispositivo como o usuário disse",
        },
      },
      required: ["device"],
    },
  },
  {
    name: "control_device",
    description:
      "Liga ou desliga UM dispositivo autorizado pelo nome. Se houver ambiguidade, o resultado traz opções e você deve perguntar ao usuário.",
    parameters: {
      type: "object",
      properties: {
        device: {
          type: "string",
          description:
            'Nome do dispositivo como o usuário disse (ex.: "luz da sala")',
        },
        action: { type: "string", enum: ["turn_on", "turn_off"] },
      },
      required: ["device", "action"],
    },
  },
  {
    name: "set_brightness",
    description: "Ajusta o brilho (0 a 100%) de uma lâmpada autorizada.",
    parameters: {
      type: "object",
      properties: {
        device: { type: "string" },
        brightness: { type: "integer", minimum: 0, maximum: 100 },
      },
      required: ["device", "brightness"],
    },
  },
  {
    name: "control_vacuum",
    description:
      "Controla um aspirador robô: start = começar a limpar a casa, pause, stop, return_to_base = voltar para a base, locate = apitar para ser encontrado, set_fan_speed = mudar a potência. Não limpa cômodos específicos.",
    parameters: {
      type: "object",
      properties: {
        device: {
          type: "string",
          description: "Nome do aspirador (vazio se a casa só tem um)",
        },
        command: { type: "string", enum: [...VACUUM_COMMANDS] },
        fan_speed: {
          type: "string",
          description:
            "Só para set_fan_speed: uma das potências listadas pelo robô",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "vacuum_water",
    description:
      "Água do aspirador robô (reservatórios de água suja e limpa), trocada a cada N dias: status = quando é a próxima troca; done = o usuário disse que já esvaziou a água suja e encheu a limpa (recomeça a contagem de dias). Use para “já troquei a água do robô” e “quando troco a água do aspirador?”.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["status", "done"] },
        device: {
          type: "string",
          description: "Nome do aspirador (vazio se a casa só tem um)",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "control_all_lights",
    description: "Liga ou desliga TODAS as luzes autorizadas da casa.",
    parameters: {
      type: "object",
      properties: { action: { type: "string", enum: ["turn_on", "turn_off"] } },
      required: ["action"],
    },
  },
  {
    name: "get_weather",
    description:
      "Previsão do tempo para a localização do usuário (GPS autorizado ou casa). Use para chuva, temperatura, guarda-chuva.",
    parameters: {
      type: "object",
      properties: {
        period: { type: "string", enum: ["now", "today", "tomorrow", "week"] },
      },
    },
  },
  {
    name: "get_datetime",
    description: "Retorna data, dia da semana e horário atuais.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "remember",
    description:
      'Salva uma memória SOMENTE quando o usuário pedir explicitamente para lembrar algo (ex.: "lembre que eu gosto de...").',
    parameters: {
      type: "object",
      properties: {
        content: {
          type: "string",
          description:
            'Fato em terceira pessoa, ex.: "O usuário prefere luz quente à noite"',
        },
        type: { type: "string", enum: ["preference", "fact", "home"] },
      },
      required: ["content"],
    },
  },
  {
    name: "forget",
    description:
      "Apaga memórias que contenham o trecho informado, quando o usuário pedir para esquecer algo.",
    parameters: {
      type: "object",
      properties: { content: { type: "string" } },
      required: ["content"],
    },
  },
  {
    name: "get_server_status",
    description:
      "Saúde do servidor da casa (ZimaOS): processador, memória, temperatura, espaço livre nos discos, há quanto tempo está ligado e se a cópia de segurança diária está em dia. Só leitura.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "list_server_services",
    description:
      "O que está instalado e rodando no servidor: serviços (com memória de cada um), apps do ZimaOS e os sistemas acompanhados (no ar? tempo de resposta). Só leitura.",
    parameters: {
      type: "object",
      properties: {
        filter: {
          type: "string",
          description: "Parte do nome para filtrar (opcional), ex.: beemash",
        },
      },
    },
  },
  {
    name: "search_files",
    description:
      "Procura arquivos pelo nome e/ou data nas pastas liberadas pelo usuário (documentos, vídeos, imagens). Só leitura; não lê o conteúdo.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Palavras do nome do arquivo ou da pasta",
        },
        kind: { type: "string", enum: ["any", "image", "video", "doc"] },
        from: {
          type: "string",
          description: "Data inicial AAAA-MM-DD (modificado a partir de)",
        },
        to: { type: "string", description: "Data final AAAA-MM-DD" },
      },
    },
  },
  {
    name: "folder_sizes",
    description:
      "Quanto espaço ocupam as pastas liberadas e quais subpastas são maiores.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "find_photos",
    description:
      "Busca FOTOS do usuário por pessoa (rostos que o usuário nomeou em Ajustes › Rostos), período (data em que a foto foi tirada), lugar (pelo GPS da foto) e/ou palavra no nome da pasta. Pode combinar tudo. As fotos aparecem na tela para o usuário. Não reconhece objetos.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "Data inicial AAAA-MM-DD" },
        to: { type: "string", description: "Data final AAAA-MM-DD" },
        place: {
          type: "string",
          description: "Cidade ou lugar onde a foto foi tirada (ex.: Ubatuba)",
        },
        query: {
          type: "string",
          description:
            "Palavra no nome da pasta/arquivo (ex.: natal, viagem). NÃO use para pessoas.",
        },
        people: {
          type: "array",
          items: { type: "string" },
          description:
            'Pessoas que aparecem nas fotos, como o usuário falou (ex.: ["esposa"], ["Luiza", "esposa"]). Todas precisam estar na foto.',
        },
      },
    },
  },
  {
    name: "car_status",
    description:
      "Carro do usuário: quilometragem, próximas manutenções (óleo, pneus, revisão, freios, seguro, IPVA...) com quanto falta, e gastos (total do ano e últimos serviços), mais o diagnóstico lido pelo adaptador OBD2 (bateria, luz de defeito, códigos, temperatura do motor, combustível no tanque, última viagem, consumo km/L e gasto de combustível no mês). Use para “quando é a próxima revisão?”, “quanto gastei com o carro?”, “como está a bateria do carro?”, “o carro tem algum defeito?”, “quanto tem de gasolina?”, “quanto gastei de combustível esse mês?”. Códigos de defeito: explique em linguagem simples e sugira levar a uma oficina; não diga que é seguro ignorar.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "car_log",
    description:
      "Registra no carro: serviço feito (“troquei o óleo hoje com 32.400 km, deu 280 reais”) e/ou a quilometragem atual (“o carro está com 33 mil km”). Só use quando o usuário CONTAR que fez algo ou informar o km.",
    parameters: {
      type: "object",
      properties: {
        done: {
          type: "array",
          items: { type: "string" },
          description:
            'O que foi feito, como o usuário falou (ex.: ["óleo"], ["rodízio", "balanceamento"], ["seguro"]). Vazio se só informou o km.',
        },
        km: { type: "number", description: "Km do painel, se o usuário disse" },
        date: { type: "string", description: "Data AAAA-MM-DD (padrão: hoje)" },
        cost: { type: "number", description: "Valor em reais, se disse" },
        place: { type: "string", description: "Onde fez (oficina), se disse" },
      },
    },
  },
  {
    name: "car_fuel_compare",
    description:
      "Etanol ou gasolina: com os preços do litro na bomba, diz qual compensa no carro do usuário (pelo consumo real dele) e quanto economiza. Use para “etanol a 4,19 e gasolina a 6,29, qual compensa?”. Não registra nada.",
    parameters: {
      type: "object",
      properties: {
        gasolina: {
          type: "number",
          description:
            "Preço do litro da gasolina em reais (se não disse, use o último pago)",
        },
        etanol: {
          type: "number",
          description: "Preço do litro do etanol em reais",
        },
      },
      required: ["etanol"],
    },
  },
  {
    name: "car_fuel",
    description:
      "Registra um abastecimento do carro (“abasteci 40 litros, 248 reais, com 32.900 km”, “coloquei 200 de etanol”). Só use quando o usuário CONTAR que abasteceu. Precisa de dois entre litros, valor total e preço por litro.",
    parameters: {
      type: "object",
      properties: {
        liters: { type: "number", description: "Litros, se disse" },
        total: {
          type: "number",
          description: "Valor total em reais, se disse",
        },
        price: {
          type: "number",
          description: "Preço por litro em reais, se disse",
        },
        fuel: {
          type: "string",
          enum: ["gasolina", "etanol", "diesel", "gnv"],
          description: "Combustível (padrão: o do último abastecimento)",
        },
        km: { type: "number", description: "Km do painel, se disse" },
        full: {
          type: "boolean",
          description:
            "Completou o tanque? Padrão true; false se disse que colocou só um pouco/um valor fixo sem encher",
        },
        place: { type: "string", description: "Posto, se disse" },
        date: { type: "string", description: "Data AAAA-MM-DD (padrão: hoje)" },
      },
    },
  },
  {
    name: "luiza_status",
    description:
      "Luiza, a filha do usuário (gestação ou bebê): semanas de gestação, data prevista, próximas consultas e exames, perguntas anotadas para a consulta, mala da maternidade, vacinas (da mãe e da bebê), crescimento com percentis da OMS, mamadas/fraldas/sono de hoje, remédios, marcos e o controle glicêmico da mãe (diabetes gestacional: medidas de hoje, médias e metas). Use para “como está a glicemia?”, “quando é a próxima consulta?”, “quanto falta?”, “qual a próxima vacina?”, “quando foi a última mamada?”.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "luiza_log",
    description:
      "Registra algo da Luiza quando o usuário CONTAR ou PEDIR para anotar: pergunta para a obstetra/pediatra (“pergunta pra pediatra se pode dar ovo”), consulta ou exame marcado, mamada, fralda, sono, febre (temperatura), remédio dado, peso/altura/cabeça medidos, vacina tomada, um marco (“ela sorriu hoje”) ou a glicemia da mãe (“glicemia em jejum deu 88”, “uma hora depois do almoço deu 132”). Nunca dê orientação médica: só anote.",
    parameters: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: [
            "pergunta",
            "consulta",
            "exame",
            "mamada",
            "fralda",
            "sono",
            "febre",
            "remedio",
            "medida",
            "vacina",
            "marco",
            "glicemia",
          ],
        },
        moment: {
          type: "string",
          enum: ["jejum", "cafe", "almoco", "jantar", "dormir", "outro"],
          description:
            "Glicemia: momento da medida (cafe/almoco/jantar = depois da refeição)",
        },
        text: {
          type: "string",
          description:
            "Pergunta, título da consulta/exame, nome do remédio ou da vacina, descrição do marco ou detalhe (ex.: “peito esquerdo”, “cocô”)",
        },
        date: {
          type: "string",
          description:
            "Data AAAA-MM-DD (consulta/exame: a data marcada; demais: padrão hoje)",
        },
        time: {
          type: "string",
          description:
            "Hora HH:MM (consulta/exame marcada, ou quando aconteceu)",
        },
        place: {
          type: "string",
          description: "Onde (consulta/exame), se disse",
        },
        value: {
          type: "number",
          description:
            "Febre: temperatura em °C · sono/mamada: minutos · glicemia: mg/dL",
        },
        weight: { type: "number", description: "Peso em kg (medida)" },
        length: {
          type: "number",
          description: "Altura/comprimento em cm (medida)",
        },
        head: {
          type: "number",
          description: "Perímetro da cabeça em cm (medida)",
        },
      },
      required: ["type"],
    },
  },
  {
    name: "create_automation_draft",
    description:
      "Cria um RASCUNHO de automação (não ativa). O usuário precisa revisar e confirmar na tela Automações. Gatilhos: horário fixo, pôr do sol, nascer do sol, sair/chegar em casa.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Nome curto da automação" },
        trigger: {
          type: "string",
          enum: ["time", "sunset", "sunrise", "leave_home", "arrive_home"],
        },
        time: {
          type: "string",
          description: "HH:MM, obrigatório quando trigger=time",
        },
        offset_minutes: {
          type: "integer",
          description: "Deslocamento para sunset/sunrise",
        },
        action: { type: "string", enum: ["turn_on", "turn_off"] },
        devices: {
          type: "array",
          items: { type: "string" },
          description: 'Nomes dos dispositivos, ou ["todas as luzes"]',
        },
      },
      required: ["name", "trigger", "action", "devices"],
    },
  },
];

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
/** “AAAA-MM-DD” → início (ou fim) do dia, horário local */
const day = (v: unknown, end = false) => {
  const m = str(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return undefined;
  const d = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    end ? 23 : 0,
    end ? 59 : 0,
    end ? 59 : 0,
  );
  return Number.isNaN(d.getTime()) ? undefined : d.getTime();
};

export function deviceSummary(d: DeviceDto) {
  return {
    entity_id: d.entityId,
    nome: d.name,
    nome_no_home_assistant: d.renamed ? d.originalName : undefined,
    estado: d.state,
    ligado: d.isOn,
    disponivel: d.available,
    brilho_pct: d.supportsBrightness ? d.brightness : undefined,
    unidade: d.unit ?? undefined,
    autorizado_para_luna: d.controllable ? d.aiAllowed : undefined,
    aspirador: d.vacuum
      ? {
          situacao: d.vacuum.status,
          bateria_pct: d.vacuum.battery,
          potencia: d.vacuum.fanSpeed,
          potencias: d.vacuum.fanSpeeds,
          erro: d.vacuum.error,
        }
      : undefined,
  };
}

/** Executor central: valida argumentos, resolve nomes em entidades reais e aplica autorização. */
export class ToolExecutor {
  constructor(
    private readonly devices: DevicesService,
    private readonly weather: WeatherService,
    private readonly memory: MemoryService,
    private readonly settings: SettingsService,
    private readonly automations: AutomationsService,
    private readonly timezone: string,
  ) {}

  private server: ServerTools | null = null;
  setServerTools(t: ServerTools) {
    this.server = t;
  }
  private car: CarService | null = null;
  setCar(c: CarService) {
    this.car = c;
  }
  private water: VacuumWater | null = null;
  setVacuumWater(w: VacuumWater) {
    this.water = w;
  }
  private luiza: LuizaService | null = null;
  setLuiza(l: LuizaService) {
    this.luiza = l;
  }

  private actor(ctx: ToolContext): Actor {
    return { source: ctx.source, userId: ctx.userId };
  }

  /** Resolve um nome em exatamente um dispositivo, ou retorna ambiguidade/erro para a IA. */
  async resolve(
    name: string,
    opts: { controllableOnly?: boolean; domain?: string } = {},
  ) {
    const exact = /^[a-z_]+\.[a-z0-9_]+$/.test(name) ? name : null;
    const matches = await this.devices.findByName(exact ?? name, opts);
    if (matches.length === 0) return { status: "not_found" as const };
    if (matches.length > 1)
      return {
        status: "ambiguous" as const,
        options: matches.map((m) => m.device),
      };
    return { status: "ok" as const, device: matches[0]!.device };
  }

  async execute(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolOutcome> {
    try {
      return await this.run(name, args, ctx);
    } catch (err) {
      const message =
        err instanceof AppError
          ? err.message
          : "Falha inesperada ao executar a ação.";
      return {
        output: { ok: false, erro: message },
        action: { tool: name, ok: false, summary: message },
      };
    }
  }

  private async run(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolOutcome> {
    switch (name) {
      case "list_devices": {
        let list = await this.devices.list();
        const category = str(args.category);
        if (CATEGORY_ENUM.includes(category))
          list = list.filter((d) => d.category === category);
        if (args.only_on === true) list = list.filter((d) => d.isOn === true);
        return {
          output: {
            ok: true,
            total: list.length,
            dispositivos: list.slice(0, 60).map(deviceSummary),
          },
        };
      }
      case "get_device_state": {
        const r = await this.resolve(str(args.device));
        if (r.status === "not_found")
          return {
            output: {
              ok: false,
              erro: `Não encontrei "${str(args.device)}" na casa.`,
            },
          };
        if (r.status === "ambiguous")
          return {
            output: {
              ok: false,
              ambiguo: true,
              opcoes: r.options.map((d) => d.name),
            },
          };
        return {
          output: {
            ok: true,
            dispositivo: deviceSummary(
              await this.devices.get(r.device.entityId),
            ),
          },
        };
      }
      case "control_device": {
        const action = str(args.action);
        if (action !== "turn_on" && action !== "turn_off")
          return { output: { ok: false, erro: "Ação inválida." } };
        const r = await this.resolve(str(args.device), {
          controllableOnly: true,
        });
        if (r.status === "not_found")
          return {
            output: {
              ok: false,
              erro: `Não encontrei "${str(args.device)}" entre os dispositivos controláveis.`,
            },
          };
        if (r.status === "ambiguous") {
          return {
            output: {
              ok: false,
              ambiguo: true,
              mensagem: "Pergunte ao usuário qual destes ele quer controlar.",
              opcoes: r.options.map((d) => d.name),
            },
          };
        }
        const after =
          action === "turn_on"
            ? await this.devices.turnOn(r.device.entityId, this.actor(ctx))
            : await this.devices.turnOff(r.device.entityId, this.actor(ctx));
        const summary = `${after.name}: ${after.isOn ? "ligado" : "desligado"}`;
        return {
          output: { ok: true, dispositivo: deviceSummary(after) },
          action: {
            tool: name,
            ok: true,
            summary,
            entityIds: [after.entityId],
          },
        };
      }
      case "set_brightness": {
        const pct = Number(args.brightness);
        if (!Number.isFinite(pct))
          return { output: { ok: false, erro: "Brilho inválido." } };
        const r = await this.resolve(str(args.device), {
          controllableOnly: true,
          domain: "light",
        });
        if (r.status === "not_found")
          return {
            output: {
              ok: false,
              erro: `Não encontrei a lâmpada "${str(args.device)}".`,
            },
          };
        if (r.status === "ambiguous")
          return {
            output: {
              ok: false,
              ambiguo: true,
              opcoes: r.options.map((d) => d.name),
            },
          };
        const after = await this.devices.setBrightness(
          r.device.entityId,
          pct,
          this.actor(ctx),
        );
        return {
          output: { ok: true, dispositivo: deviceSummary(after) },
          action: {
            tool: name,
            ok: true,
            summary: `${after.name}: brilho ${after.brightness ?? 0}%`,
            entityIds: [after.entityId],
          },
        };
      }
      case "control_vacuum": {
        const command = str(args.command) as (typeof VACUUM_COMMANDS)[number];
        if (!VACUUM_COMMANDS.includes(command))
          return { output: { ok: false, erro: "Comando inválido." } };
        let target: DeviceDto;
        if (str(args.device)) {
          const r = await this.resolve(str(args.device), {
            controllableOnly: true,
            domain: "vacuum",
          });
          if (r.status === "not_found")
            return {
              output: {
                ok: false,
                erro: `Não encontrei o aspirador "${str(args.device)}".`,
              },
            };
          if (r.status === "ambiguous")
            return {
              output: {
                ok: false,
                ambiguo: true,
                opcoes: r.options.map((d) => d.name),
              },
            };
          target = r.device;
        } else {
          const all = (await this.devices.list()).filter(
            (d) => d.domain === "vacuum",
          );
          if (!all.length)
            return {
              output: {
                ok: false,
                erro: "Não há aspirador robô no Home Assistant.",
              },
            };
          if (all.length > 1)
            return {
              output: {
                ok: false,
                ambiguo: true,
                mensagem: "Pergunte qual aspirador.",
                opcoes: all.map((d) => d.name),
              },
            };
          target = all[0]!;
        }
        const after = await this.devices.vacuumCommand(
          target.entityId,
          command,
          this.actor(ctx),
          str(args.fan_speed) || undefined,
        );
        return {
          output: { ok: true, dispositivo: deviceSummary(after) },
          action: {
            tool: `vacuum_${command}`,
            ok: true,
            summary: `${after.name}: ${after.vacuum?.status ?? after.state}`,
            entityIds: [after.entityId],
          },
        };
      }
      case "vacuum_water": {
        if (!this.water)
          return {
            output: { ok: false, erro: "Lembrete da água indisponível." },
          };
        let target: DeviceDto;
        if (str(args.device)) {
          const r = await this.resolve(str(args.device), { domain: "vacuum" });
          if (r.status === "not_found")
            return {
              output: {
                ok: false,
                erro: `Não encontrei o aspirador "${str(args.device)}".`,
              },
            };
          if (r.status === "ambiguous")
            return {
              output: {
                ok: false,
                ambiguo: true,
                opcoes: r.options.map((d) => d.name),
              },
            };
          target = r.device;
        } else {
          const all = (await this.devices.list()).filter(
            (d) => d.domain === "vacuum",
          );
          if (!all.length)
            return {
              output: {
                ok: false,
                erro: "Não há aspirador robô no Home Assistant.",
              },
            };
          if (all.length > 1)
            return {
              output: {
                ok: false,
                ambiguo: true,
                mensagem: "Pergunte qual aspirador.",
                opcoes: all.map((d) => d.name),
              },
            };
          target = all[0]!;
        }
        if (str(args.action) === "done") {
          const w = await this.water.reset(target.entityId);
          return {
            output: {
              ok: true,
              aspirador: target.name,
              proxima_troca: w.nextDay,
              a_cada_dias: w.every,
            },
            action: {
              tool: name,
              ok: true,
              summary: `${target.name}: água trocada`,
              entityIds: [target.entityId],
            },
          };
        }
        const w = this.water.info(target.entityId);
        return {
          output: {
            ok: true,
            aspirador: target.name,
            dias_desde_a_troca: w.count,
            a_cada_dias: w.every,
            proxima_troca: w.nextDay,
            hora_de_trocar: w.due,
          },
        };
      }
      case "control_all_lights": {
        const action = str(args.action) === "turn_on" ? "turn_on" : "turn_off";
        const results = await this.devices.bulk(
          "light",
          action,
          this.actor(ctx),
        );
        const ok = results.filter((r) => r.ok);
        const failed = results.filter((r) => !r.ok);
        const summary =
          results.length === 0
            ? "Nenhuma luz autorizada encontrada"
            : `${ok.length} luz(es) ${action === "turn_on" ? "ligada(s)" : "desligada(s)"}${failed.length ? `, ${failed.length} falha(s)` : ""}`;
        return {
          output: {
            ok: failed.length === 0 && results.length > 0,
            alteradas: ok.map((r) => r.device.name),
            falhas: failed.map((r) => ({ nome: r.device.name, erro: r.error })),
          },
          action: {
            tool: name,
            ok: failed.length === 0 && results.length > 0,
            summary,
            entityIds: ok.map((r) => r.device.entityId),
          },
        };
      }
      case "get_weather": {
        const period = (
          ["now", "today", "tomorrow", "week"].includes(str(args.period))
            ? str(args.period)
            : "today"
        ) as "now" | "today" | "tomorrow" | "week";
        let coords = ctx.location ?? null;
        let label: string | null = coords ? "sua localização atual" : null;
        if (!coords) {
          const s = await this.settings.get(ctx.userId);
          if (s.homeLocation) {
            coords = {
              latitude: s.homeLocation.latitude,
              longitude: s.homeLocation.longitude,
            };
            label = ctx.cloud ? "casa" : s.homeLocation.name;
          }
        }
        if (!coords) {
          return {
            output: {
              ok: false,
              erro: "Localização indisponível. Peça ao usuário para permitir o GPS no app ou definir a localização de casa em Configurações.",
            },
          };
        }
        const w = await this.weather.forecast(
          coords.latitude,
          coords.longitude,
          label,
        );
        return { output: { ok: true, ...WS.summarize(w, period) } };
      }
      case "get_datetime": {
        const now = new Date();
        const fmt = (o: Intl.DateTimeFormatOptions) =>
          new Intl.DateTimeFormat("pt-BR", {
            timeZone: this.timezone,
            ...o,
          }).format(now);
        return {
          output: {
            ok: true,
            data: fmt({ dateStyle: "full" }),
            hora: fmt({ hour: "2-digit", minute: "2-digit" }),
            fuso: this.timezone,
          },
        };
      }
      case "remember": {
        const content = str(args.content);
        if (content.length < 3)
          return { output: { ok: false, erro: "Conteúdo vazio." } };
        const type = (
          ["preference", "fact", "home"].includes(str(args.type))
            ? str(args.type)
            : "fact"
        ) as "preference" | "fact" | "home";
        const m = await this.memory.add(ctx.userId, {
          type,
          content,
          source: "conversation",
        });
        return {
          output: { ok: true, memoria: m.content },
          action: {
            tool: name,
            ok: true,
            summary: `Memória salva: ${m.content}`,
          },
        };
      }
      case "forget": {
        const n = await this.memory.forgetMatching(
          ctx.userId,
          str(args.content),
        );
        return {
          output: { ok: true, removidas: n },
          action: {
            tool: name,
            ok: n > 0,
            summary: n
              ? `${n} memória(s) apagada(s)`
              : "Nenhuma memória correspondente",
          },
        };
      }
      case "get_server_status": {
        if (!this.server)
          return {
            output: { ok: false, erro: "Consulta do servidor indisponível." },
          };
        const st = this.server.info.status();
        const gb = (b: number) => Math.round((b / 1024 ** 3) * 10) / 10;
        return {
          output: {
            ok: true,
            servidor: st.hostname,
            sistema: st.system,
            ligado_ha_horas: st.uptimeHours,
            processador: {
              modelo: st.cpu.model,
              nucleos: st.cpu.cores,
              uso_pct: st.cpu.usagePct,
              carga_1min: st.cpu.load1,
            },
            memoria: {
              total_gb: gb(st.memory.totalBytes),
              livre_gb: gb(st.memory.availableBytes),
              uso_pct: st.memory.usedPct,
            },
            temperatura_c: st.temperatureC,
            discos: st.disks.map((d) => ({
              ponto: d.mount,
              total_gb: gb(d.totalBytes),
              livre_gb: gb(d.freeBytes),
              uso_pct: d.usedPct,
            })),
            copia_de_seguranca: (() => {
              const b = this.server.backup?.status();
              if (!b)
                return "não configurada (sudo bash scripts/backup-setup.sh)";
              return {
                em_dia: b.ok && !b.stale,
                ultima_copia_boa: b.lastOk,
                erro: b.ok ? undefined : b.error,
                onde: b.dest,
                dias_guardados: b.kept,
                livre_no_hd_gb:
                  b.freeBytes != null ? gb(b.freeBytes) : undefined,
              };
            })(),
          },
        };
      }
      case "list_server_services": {
        if (!this.server)
          return {
            output: { ok: false, erro: "Consulta do servidor indisponível." },
          };
        const f = str(args.filter).toLowerCase();
        const [services, apps] = await Promise.all([
          this.server.info.services(),
          this.server.info.containers(),
        ]);
        const mb = (b: number | null) =>
          b === null ? null : Math.round(b / 1024 / 1024);
        const svc = services.filter(
          (x) =>
            !f ||
            x.name.toLowerCase().includes(f) ||
            x.description.toLowerCase().includes(f),
        );
        const sys = this.server.systems
          .status()
          .filter((x) => !f || x.name.toLowerCase().includes(f));
        return {
          output: {
            ok: true,
            servicos_rodando: svc
              .slice(0, 40)
              .map((x) => ({
                nome: x.name,
                descricao: x.description,
                memoria_mb: mb(x.memBytes),
              })),
            total_servicos: svc.length,
            apps_zimaos: apps.length
              ? apps
                  .filter((a) => !f || a.name.toLowerCase().includes(f))
                  .map((a) => ({ nome: a.name, situacao: a.status }))
              : "sem permissão para ver os apps do ZimaOS (contêineres)",
            sistemas_acompanhados: sys.map((x) => ({
              nome: x.name,
              situacao: x.state,
              resposta_ms: x.latencyMs,
              processador_pct: x.service?.cpuPct ?? null,
              memoria_mb: mb(x.service?.memBytes ?? null),
              erro: x.error,
            })),
          },
        };
      }
      case "search_files": {
        if (!this.server)
          return {
            output: { ok: false, erro: "Consulta de arquivos indisponível." },
          };
        if (!this.server.files.folders().length)
          return {
            output: {
              ok: false,
              erro: "Nenhuma pasta liberada. O usuário precisa liberar pastas em Ajustes › Servidor e fotos.",
            },
          };
        const kind = ["any", "image", "video", "doc"].includes(str(args.kind))
          ? (str(args.kind) as "any")
          : "any";
        const r = await this.server.files.search({
          query: str(args.query),
          kind,
          since: day(args.from),
          until: day(args.to, true),
        });
        return {
          output: {
            ok: true,
            total: r.total,
            arquivos: r.hits.map((h) => ({
              pasta: h.folder,
              caminho: h.path,
              tamanho_mb: Math.round((h.sizeBytes / 1024 / 1024) * 10) / 10,
              modificado: h.modified.slice(0, 10),
            })),
          },
        };
      }
      case "folder_sizes": {
        if (!this.server)
          return {
            output: { ok: false, erro: "Consulta de arquivos indisponível." },
          };
        if (!this.server.files.folders().length)
          return {
            output: {
              ok: false,
              erro: "Nenhuma pasta liberada em Ajustes › Servidor e fotos.",
            },
          };
        const gb = (b: number) => Math.round((b / 1024 ** 3) * 100) / 100;
        const r = await this.server.files.sizes();
        return {
          output: {
            ok: true,
            pastas: r.map((x) => ({
              pasta: x.folder,
              total_gb: gb(x.totalBytes),
              arquivos: x.files,
              maiores: x.parts.map((p) => ({ nome: p.name, gb: gb(p.bytes) })),
            })),
          },
        };
      }
      case "find_photos": {
        if (!this.server)
          return {
            output: { ok: false, erro: "Busca de fotos indisponível." },
          };
        if (!this.server.files.folders().some((f) => f.photos))
          return {
            output: {
              ok: false,
              erro: "Nenhuma pasta de fotos liberada. O usuário precisa escolher em Ajustes › Servidor e fotos.",
            },
          };
        let near: { lat: number; lon: number; km: number } | undefined;
        let placeName: string | null = null;
        if (str(args.place)) {
          const g = await this.weather.geocode(str(args.place)).catch(() => []);
          if (!g.length)
            return {
              output: {
                ok: false,
                erro: `Não encontrei o lugar "${str(args.place)}".`,
              },
            };
          near = { lat: g[0]!.latitude, lon: g[0]!.longitude, km: 25 };
          placeName = g[0]!.name;
        }
        // Pessoas: pelos rostos que o usuário nomeou (a IA às vezes manda o nome em “query”)
        const faces = this.server.faces;
        let query = str(args.query);
        let people = Array.isArray(args.people)
          ? args.people.map(str).filter(Boolean)
          : [];
        if (
          !people.length &&
          query &&
          faces?.photosOf([query]).matched.length
        ) {
          people = [query];
          query = "";
        }
        let ids: Set<string> | undefined;
        let who: string[] = [];
        if (people.length) {
          const known = faces?.names() ?? [];
          if (!faces || !known.length)
            return {
              output: {
                ok: false,
                erro: "Ainda não há ninguém com nome no reconhecimento de rostos. Diga ao usuário para ligar e dar nome às pessoas em Ajustes › Rostos (a leitura das fotos roda de madrugada).",
              },
            };
          const m = faces.photosOf(people);
          if (m.unknown.length)
            return {
              output: {
                ok: false,
                erro: `Não conheço o rosto de: ${m.unknown.join(", ")}. Pessoas com nome em Ajustes › Rostos: ${known.join(", ")}. Se for uma delas com outro nome, pergunte; senão, diga para dar o nome em Ajustes › Rostos.`,
              },
            };
          ids = m.ids;
          who = m.matched;
        }
        const r = this.server.files.findPhotos({
          from: day(args.from),
          to: day(args.to, true),
          query,
          near,
          limit: 24,
          ids,
        });
        const when = (p: { taken: number }) =>
          new Date(p.taken).toISOString().slice(0, 10);
        const desc = [
          who.length ? `de ${who.join(" e ")}` : "",
          str(args.from) && str(args.to)
            ? `de ${str(args.from)} a ${str(args.to)}`
            : "",
          placeName ? `em ${placeName}` : "",
          query ? `“${query}”` : "",
        ]
          .filter(Boolean)
          .join(" ");
        return {
          output: {
            ok: true,
            total: r.total,
            mostrando: r.photos.length,
            pessoas: who,
            lugar: placeName,
            primeira: r.photos.at(-1) ? when(r.photos.at(-1)!) : null,
            ultima: r.photos[0] ? when(r.photos[0]) : null,
            aviso: r.total
              ? "As fotos já aparecem na tela; não liste os nomes dos arquivos."
              : who.length
                ? `Nenhuma foto ${desc}. Pode ser que a leitura dos rostos ainda não tenha chegado em todas as fotos (ela roda de madrugada).`
                : query
                  ? `Nenhuma pasta ou arquivo tem "${query}" no nome. Para pessoas, a Luna usa os rostos com nome em Ajustes › Rostos: sugira dar o nome lá. Não fale em "período" se o usuário não pediu data.`
                  : "Nenhuma foto nesse filtro: diga isso e sugira outra data ou lugar.",
          },
          action: {
            tool: "show_photos",
            ok: r.total > 0,
            summary: r.total
              ? `${r.total} foto${r.total === 1 ? "" : "s"}${desc ? ` ${desc}` : ""}`
              : `Nenhuma foto${desc ? ` ${desc}` : ""}`,
            photos: r.photos.map((p) => ({
              id: p.id,
              taken: new Date(p.taken).toISOString(),
              name: p.name,
            })),
          },
        };
      }
      case "car_status": {
        if (!this.car)
          return { output: { ok: false, erro: "Carro indisponível." } };
        const st = this.car.status();
        if (!st.car)
          return {
            output: {
              ok: false,
              erro: "O carro ainda não foi cadastrado. Diga para abrir a tela Carro e fazer o cadastro.",
            },
          };
        const brl = (v: number) =>
          `R$ ${v.toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
        return {
          output: {
            ok: true,
            carro: st.car.model,
            km: st.car.km,
            km_por_mes: st.kmPerMonth,
            manutencoes: st.items.map((i) => ({
              item: i.name,
              situacao: {
                ok: "em dia",
                warn: "chegando",
                late: "atrasado",
                unknown: "sem a data/km da última vez",
              }[i.level],
              falta: i.level === "unknown" ? null : i.due,
              proximo_km: i.nextKm,
              data: i.nextDate,
              previsao_pelo_uso: i.estDate,
            })),
            gasto_no_ano: brl(st.stats.yearCost),
            consumo: st.fuel.fills.length
              ? {
                  media_km_l: st.fuel.avgKmL,
                  ultimo_tanque_km_l: st.fuel.lastKmL,
                  combustivel_no_mes: brl(st.fuel.monthCost),
                  custo_por_km:
                    st.fuel.costPerKm != null ? brl(st.fuel.costPerKm) : null,
                  etanol_compensa_ate:
                    st.fuel.ethanolMax != null ? brl(st.fuel.ethanolMax) : null,
                  ultimos_abastecimentos: st.fuel.fills
                    .slice(0, 4)
                    .map((f) => ({
                      data: f.date,
                      litros: f.liters,
                      combustivel: f.fuel,
                      total: brl(f.total),
                      preco_litro: brl(f.price),
                      km: f.km,
                      km_l: f.kmL,
                      posto: f.place,
                    })),
                }
              : "nenhum abastecimento registrado",
            diagnostico_obd2: st.obd?.last
              ? {
                  lido_em: st.obd.last.at,
                  bateria_volts: st.obd.last.battery,
                  bateria_fraca: st.obd.low,
                  motor_ligado_na_leitura: st.obd.last.running,
                  ultima_leitura_com_ignicao: st.obd.lastFull
                    ? {
                        em: st.obd.lastFull.at,
                        luz_de_defeito: st.obd.lastFull.mil
                          ? st.obd.lastFull.mil.on
                            ? "acesa"
                            : "apagada"
                          : "não informou",
                        codigos_guardados: st.obd.lastFull.stored,
                        codigos_pendentes: st.obd.lastFull.pending,
                        codigos_permanentes: st.obd.lastFull.permanent,
                        temperatura_motor_c: st.obd.lastFull.coolant,
                        bateria_com_motor_ligado: st.obd.lastFull.batteryEnd,
                      }
                    : "o carro ainda não foi lido com a ignição ligada",
                  combustivel: ((f) =>
                    f.supported === false
                      ? f.now?.calc
                        ? {
                            tanque_calculado: {
                              porcento_aprox: f.now.pct,
                              litros_aprox: f.now.liters,
                              autonomia_km: f.now.rangeKm,
                              desde_tanque_cheio_em: f.now.calc.from,
                              km_rodados_desde: f.now.calc.km,
                            },
                            observacao:
                              "O carro não informa o nível pelo OBD2: é uma conta (último tanque cheio, abastecimentos e km rodados pelo consumo médio). Diga que é aproximado.",
                          }
                        : "este carro não informa o nível do tanque pelo OBD2; para calcular, falta a capacidade do tanque, um tanque cheio com km anotado ou o consumo médio (2 tanques cheios)"
                      : {
                          tanque_agora: f.now
                            ? {
                                porcento: f.now.pct,
                                litros: f.now.liters,
                                autonomia_km: f.now.rangeKm,
                                lido_em: f.now.at,
                              }
                            : "ainda sem leitura do tanque (ligue o carro na garagem)",
                          capacidade_tanque_litros:
                            f.tankL != null
                              ? `${f.tankL}${f.tankEstimated ? " (estimada pelos abastecimentos)" : ""}`
                              : "não informada",
                          ultima_viagem: f.lastTrip
                            ? {
                                chegou_em: f.lastTrip.at,
                                km: f.lastTrip.km,
                                litros: f.lastTrip.liters,
                                custo:
                                  f.lastTrip.cost != null
                                    ? brl(f.lastTrip.cost)
                                    : null,
                              }
                            : null,
                          consumo_medio_km_l:
                            f.avg.kmL ??
                            `juntando dados (${f.avg.km} de 100 km)`,
                          gasto_combustivel_mes: f.month
                            ? {
                                valor: brl(f.month.cost),
                                km: f.month.km,
                                calculado_por: f.month.via,
                              }
                            : null,
                          observacao:
                            "O tablet só lê o carro na garagem: viagens são de uma leitura à outra, e o medidor do tanque é aproximado.",
                        })(st.obd.fuel),
                }
              : "sem leitura do adaptador OBD2 (a ponte do carro fica nos Ajustes do app Luna do tablet)",
            estacionado: st.parked
              ? {
                  onde: st.parked.home
                    ? "em casa"
                    : st.parked.distM != null
                      ? `a ${(st.parked.distM / 1000).toFixed(1)} km de casa`
                      : "local guardado (casa não cadastrada)",
                  quando: st.parked.at,
                }
              : "sem local guardado",
            ultimos_servicos: st.services
              .slice(0, 5)
              .map((r) => ({
                data: r.date,
                o_que: r.names.join(", "),
                km: r.km,
                valor: r.cost != null ? brl(r.cost) : null,
                onde: r.place,
              })),
          },
        };
      }
      case "car_log": {
        if (!this.car)
          return { output: { ok: false, erro: "Carro indisponível." } };
        if (!this.car.status().car)
          return {
            output: {
              ok: false,
              erro: "O carro ainda não foi cadastrado. Diga para abrir a tela Carro e fazer o cadastro.",
            },
          };
        const done = Array.isArray(args.done)
          ? args.done.map(str).filter(Boolean)
          : [];
        const kmArg =
          typeof args.km === "number" && Number.isFinite(args.km) && args.km > 0
            ? Math.round(args.km)
            : null;
        const date = /^\d{4}-\d{2}-\d{2}$/.test(str(args.date))
          ? str(args.date)
          : this.car.today();
        if (!done.length) {
          if (kmArg == null)
            return {
              output: {
                ok: false,
                erro: "Diga o que foi feito ou o km do painel.",
              },
            };
          const st = this.car.setKm(kmArg);
          const next = st.items.find(
            (i) => i.level === "warn" || i.level === "late",
          );
          return {
            output: {
              ok: true,
              km: kmArg,
              proximo: next ? `${next.name}: ${next.due}` : null,
            },
            action: {
              tool: "car_log",
              ok: true,
              summary: `Carro: ${kmArg.toLocaleString("pt-BR")} km`,
            },
          };
        }
        const { found, unknown } = this.car.findItems(done);
        const cost =
          typeof args.cost === "number" && args.cost >= 0
            ? Math.round(args.cost * 100) / 100
            : null;
        const r = this.car.addService({
          date,
          km: kmArg,
          itemIds: found.map((i) => i.id),
          extra: unknown.length ? unknown.join(", ").slice(0, 60) : null,
          cost,
          place: str(args.place).slice(0, 60) || null,
          note: null,
        });
        const next = found
          .map((f) => r.status.items.find((i) => i.id === f.id))
          .filter(Boolean)
          .map(
            (i) =>
              `${i!.name}: próxima ${i!.nextKm ? `com ${i!.nextKm.toLocaleString("pt-BR")} km` : ""}${i!.nextKm && i!.nextDate ? " ou " : ""}${i!.nextDate ? `em ${i!.nextDate}` : ""}`,
          );
        return {
          output: {
            ok: true,
            registrado: r.record.names,
            data: date,
            km: kmArg,
            valor: cost,
            proximas: next,
            aviso:
              kmArg == null
                ? "Sem o km, a próxima por km não foi recalculada: pergunte o km do painel se fizer sentido."
                : undefined,
          },
          action: {
            tool: "car_log",
            ok: true,
            summary: `Carro: ${r.record.names.join(", ")}${cost != null ? ` · R$ ${cost.toLocaleString("pt-BR")}` : ""}`,
          },
        };
      }
      case "car_fuel_compare": {
        if (!this.car)
          return { output: { ok: false, erro: "Carro indisponível." } };
        const st = this.car.status();
        const price = (v: unknown) =>
          typeof v === "number" && v >= 1 && v <= 20 ? v : null;
        const gas = price(args.gasolina) ?? st.fuel.lastGasPrice;
        const eth = price(args.etanol);
        if (!eth)
          return {
            output: { ok: false, erro: "Diga o preço do litro do etanol." },
          };
        if (!gas)
          return {
            output: { ok: false, erro: "Diga o preço do litro da gasolina." },
          };
        const c = compareFuel(st.fuel, gas, eth);
        const brl = (n: number) =>
          `R$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        return {
          output: {
            ok: true,
            compensa:
              c.winner === "empate"
                ? "tanto faz (diferença menor que 2%)"
                : c.winner,
            gasolina: brl(gas),
            etanol: brl(eth),
            etanol_compensa_ate: brl(c.ethanolMax),
            custo_por_km:
              c.gasPerKm != null
                ? { gasolina: brl(c.gasPerKm), etanol: brl(c.ethPerKm!) }
                : null,
            economia_num_tanque: c.saving != null ? brl(c.saving) : null,
            base: c.real
              ? `consumo real do carro: gasolina ${st.fuel.gasKmL} km/l, etanol ${st.fuel.ethKmL} km/l`
              : "regra dos 70% (ainda sem tanques cheios dos dois combustíveis anotados)",
          },
        };
      }
      case "car_fuel": {
        if (!this.car)
          return { output: { ok: false, erro: "Carro indisponível." } };
        const st0 = this.car.status();
        if (!st0.car)
          return {
            output: {
              ok: false,
              erro: "O carro ainda não foi cadastrado. Diga para abrir a tela Carro e fazer o cadastro.",
            },
          };
        const pos = (v: unknown) =>
          typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
        const fuel =
          (["gasolina", "etanol", "diesel", "gnv"] as const).find(
            (f) => f === str(args.fuel),
          ) ??
          st0.fuel.fills[0]?.fuel ??
          "gasolina";
        const kmF = pos(args.km) != null ? Math.round(pos(args.km)!) : null;
        try {
          const r = this.car.addFuel({
            date: /^\d{4}-\d{2}-\d{2}$/.test(str(args.date))
              ? str(args.date)
              : this.car.today(),
            km: kmF,
            liters: pos(args.liters),
            total: pos(args.total),
            price: pos(args.price),
            fuel,
            full: args.full !== false,
            place: str(args.place).slice(0, 60) || null,
          });
          const v = r.status.fuel.fills.find((f) => f.id === r.record.id);
          const brl = (n: number) =>
            `R$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
          return {
            output: {
              ok: true,
              litros: r.record.liters,
              total: brl(r.record.total),
              preco_litro: brl(r.record.price),
              combustivel: fuel,
              consumo_deste_tanque_km_l: v?.kmL ?? null,
              media_km_l: r.status.fuel.avgKmL,
              aviso:
                kmF == null
                  ? "Sem o km do painel não dá para calcular o consumo: pergunte o km se fizer sentido."
                  : undefined,
            },
            action: {
              tool: "car_fuel",
              ok: true,
              summary: `Carro: abastecimento ${r.record.liters.toLocaleString("pt-BR")} L · ${brl(r.record.total)}`,
            },
          };
        } catch (e) {
          return {
            output: {
              ok: false,
              erro: e instanceof Error ? e.message : "Não consegui registrar.",
            },
          };
        }
      }
      case "luiza_status": {
        if (!this.luiza || !this.luiza.lunaAccess)
          return {
            output: {
              ok: false,
              erro: "Os dados da Luiza ficam só no app Luiza (a Luna está sem acesso, por escolha da família).",
            },
          };
        return {
          output: {
            ok: true,
            ...this.luiza.summaryFor(this.luiza.status(ctx.userId)),
          },
        };
      }
      case "luiza_log": {
        const lz = this.luiza;
        if (!lz || !lz.lunaAccess)
          return {
            output: {
              ok: false,
              erro: "Os dados da Luiza ficam só no app Luiza (a Luna está sem acesso, por escolha da família).",
            },
          };
        const kind = str(args.type);
        const txt = str(args.text).slice(0, 160);
        const today = lz.today();
        const date = /^\d{4}-\d{2}-\d{2}$/.test(str(args.date))
          ? str(args.date)
          : today;
        const time = /^\d{2}:\d{2}$/.test(str(args.time))
          ? str(args.time)
          : null;
        const num = (v: unknown) =>
          typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
        const done = (
          summary: string,
          extra: Record<string, unknown> = {},
        ) => ({
          output: { ok: true, registrado: summary, ...extra },
          action: {
            tool: "luiza_log",
            ok: true,
            summary: `${lz.name}: ${summary}`,
          },
        });
        try {
          switch (kind) {
            case "pergunta":
              if (!txt)
                return { output: { ok: false, erro: "Qual é a pergunta?" } };
              lz.addQuestion(txt, ctx.userId);
              return done(`pergunta anotada: “${txt}”`);
            case "consulta":
            case "exame":
              if (!/^\d{4}-\d{2}-\d{2}$/.test(str(args.date)))
                return {
                  output: {
                    ok: false,
                    erro: "Pergunte a data da consulta/exame.",
                  },
                };
              lz.addAgenda(
                {
                  kind,
                  title: txt || (kind === "consulta" ? "Consulta" : "Exame"),
                  date,
                  time,
                  place: str(args.place).slice(0, 60) || null,
                  note: null,
                },
                ctx.userId,
              );
              return done(
                `${txt || kind} em ${date}${time ? ` às ${time}` : ""}`,
              );
            case "medida": {
              const r = lz.addGrowth(
                {
                  date,
                  weight: num(args.weight),
                  length: num(args.length),
                  head: num(args.head),
                },
                ctx.userId,
              );
              const g = r.status.growth.find((x) => x.id === r.item.id);
              return done("medidas", {
                percentil_peso: g?.pWeight,
                percentil_altura: g?.pLength,
                percentil_cabeca: g?.pHead,
              });
            }
            case "vacina": {
              const st = lz.status();
              const n = txt
                .normalize("NFD")
                .replace(/[\u0300-\u036f]/g, "")
                .toLowerCase();
              const v = st.vaccines.find(
                (x) =>
                  x.level !== "done" &&
                  n &&
                  x.name
                    .normalize("NFD")
                    .replace(/[\u0300-\u036f]/g, "")
                    .toLowerCase()
                    .includes(n.split(" ")[0]!),
              );
              if (!v)
                return {
                  output: {
                    ok: false,
                    erro: "Não achei essa vacina pendente no calendário. Peça para marcar no app Luiza.",
                  },
                };
              lz.setVaccine(v.id, date, ctx.userId);
              return done(`vacina ${v.name} em ${date}`);
            }
            case "glicemia": {
              const v = num(args.value);
              if (!v || v < 20 || v > 600)
                return {
                  output: { ok: false, erro: "Qual foi o valor (mg/dL)?" },
                };
              const m = str(args.moment);
              if (
                ![
                  "jejum",
                  "cafe",
                  "almoco",
                  "jantar",
                  "dormir",
                  "outro",
                ].includes(m)
              )
                return {
                  output: {
                    ok: false,
                    erro: "Pergunte se foi em jejum ou depois de qual refeição.",
                  },
                };
              const r = lz.addGlucose(
                {
                  at: time ? lz.localIso(date, time) : null,
                  value: v,
                  moment: m as "jejum",
                  note: txt || null,
                  source: "digitado",
                },
                ctx.userId,
              );
              return done(`glicemia ${r.item.value} mg/dL (${r.item.label})`, {
                meta: r.item.limit,
                acima_da_meta: r.item.high,
              });
            }
            case "marco":
              if (!txt)
                return { output: { ok: false, erro: "Qual foi o marco?" } };
              lz.addMilestone({ date, text: txt }, ctx.userId);
              return done(`marco: ${txt}`);
            case "mamada":
            case "fralda":
            case "sono":
            case "febre":
            case "remedio": {
              if (kind === "febre" && !num(args.value))
                return {
                  output: { ok: false, erro: "Qual foi a temperatura?" },
                };
              let medId: string | null = null;
              if (kind === "remedio") {
                const n = txt.toLowerCase();
                medId =
                  lz
                    .status()
                    .meds.find(
                      (m) =>
                        n && m.name.toLowerCase().includes(n.split(" ")[0]!),
                    )?.id ?? null;
              }
              const at = time ? lz.localIso(date, time) : null;
              lz.addLog(
                {
                  kind,
                  at,
                  value: num(args.value),
                  detail: txt || null,
                  medId,
                },
                ctx.userId,
              );
              const med = medId
                ? lz.status().meds.find((m) => m.id === medId)
                : null;
              return done(
                `${kind}${txt ? ` (${txt})` : ""}${num(args.value) ? ` · ${num(args.value)}` : ""}`,
                med?.nextAt ? { proxima_dose: med.nextAt } : {},
              );
            }
            default:
              return {
                output: { ok: false, erro: "Tipo de registro desconhecido." },
              };
          }
        } catch (e) {
          return {
            output: {
              ok: false,
              erro: e instanceof Error ? e.message : "Não consegui registrar.",
            },
          };
        }
      }
      case "create_automation_draft": {
        const names = Array.isArray(args.devices)
          ? args.devices.map(str).filter(Boolean)
          : [];
        const allLights = names.some((n) =>
          /todas?\s+as\s+luze?s|todas as l[aâ]mpadas|^luzes$/i.test(n),
        );
        let target: "all_lights" | string[] = "all_lights";
        if (!allLights) {
          const ids: string[] = [];
          for (const n of names) {
            const r = await this.resolve(n, { controllableOnly: true });
            if (r.status === "not_found")
              return { output: { ok: false, erro: `Não encontrei "${n}".` } };
            if (r.status === "ambiguous")
              return {
                output: {
                  ok: false,
                  ambiguo: true,
                  opcoes: r.options.map((d) => d.name),
                },
              };
            ids.push(r.device.entityId);
          }
          if (!ids.length)
            return {
              output: {
                ok: false,
                erro: "Informe quais dispositivos a automação deve controlar.",
              },
            };
          target = ids;
        }
        const triggerType = str(args.trigger);
        let trigger: Record<string, unknown>;
        if (triggerType === "time")
          trigger = { type: "time", at: str(args.time).padStart(5, "0") };
        else if (triggerType === "sunset" || triggerType === "sunrise")
          trigger = {
            type: triggerType,
            offsetMinutes: Number(args.offset_minutes ?? 0) || 0,
          };
        else if (
          triggerType === "leave_home" ||
          triggerType === "arrive_home"
        ) {
          const persons = await this.automations.persons();
          if (persons.length !== 1) {
            return {
              output: {
                ok: false,
                erro: persons.length
                  ? "Há mais de uma pessoa no Home Assistant; crie esta automação pela tela Automações escolhendo a pessoa."
                  : "Não há entidades person no Home Assistant (configure o app Companion).",
              },
            };
          }
          trigger = { type: triggerType, personEntityId: persons[0]!.entityId };
        } else return { output: { ok: false, erro: "Gatilho não suportado." } };
        const rule = await this.automations.createDraft(
          {
            name: str(args.name) || "Automação da Luna",
            trigger,
            action: { service: str(args.action), target },
          },
          ctx.userId,
        );
        return {
          output: {
            ok: true,
            rascunho: rule.description,
            status:
              "rascunho — aguardando confirmação do usuário na tela Automações",
          },
          action: {
            tool: name,
            ok: true,
            summary: `Rascunho criado: ${rule.description} Confirme em Automações.`,
          },
        };
      }
      default:
        return {
          output: { ok: false, erro: `Ferramenta desconhecida: ${name}` },
        };
    }
  }
}
