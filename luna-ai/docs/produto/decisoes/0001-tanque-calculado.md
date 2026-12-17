# 0001 — Tanque calculado quando o carro não informa o nível

- **Data:** 2026-12-16 · **Status:** aceita

## Contexto
O Peugeot 2008 não responde o PID 2F (nível do tanque) pelo OBD2, mas informa os km rodados desde
que os códigos foram apagados (PID 31). O Daniel quer saber quanto combustível tem.

## Opções
1. Comandos próprios da Peugeot (modo 22) — códigos não públicos, teria que testar às cegas no carro.
2. Conta pelos abastecimentos e km — aproximada, sem risco, usa dados que já existem.

## Decisão
Opção 2: parte do último tanque cheio com km, soma abastecimentos seguintes, desconta km rodados
pelo consumo médio dos tanques cheios. O km do carro anda sozinho pelo contador do OBD; km digitado à
mão reinicia a conta para não somar duas vezes.

## Consequências
Valor sempre marcado como "~" e "calculado". Erra mais quando o uso muda (cidade × estrada) e
volta a acertar a cada tanque cheio.
