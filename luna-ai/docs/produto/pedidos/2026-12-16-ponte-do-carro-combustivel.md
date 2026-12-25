# Ponte do carro: combustível, km automático e aviso de leitura

- **Data:** 2026-12-16 · **Status:** falta testar no aparelho · **Projeto:** luna-ai
- **Pedido (palavras do Daniel):** "não trouxe todas as informações, por exemplo combustível
  utilizado, gasto, disponível e km por litro" · "Quando o sistema fizer a leitura do obd mande um
  push no meu celular no app carro"

## Critérios de aceite
- [x] Carro que informa o tanque: %, litros, autonomia, última viagem, consumo e gasto do mês.
- [x] Carro que não informa (Peugeot 2008): tanque calculado ("~") — ver decisão 0001.
- [x] Km do carro sobe sozinho pelo contador do OBD; km digitado reinicia a conta.
- [x] Leitura automática na chegada; tentativas de novo em 1 min se não conectar.
- [x] Aviso "Leitura feita e atualizada" no app Carro quando o carro responde (no máximo a cada 30 min).
- [x] Com o motor desligado a ponte só lê a bateria (poupa a bateria do carro).
- [ ] Testado no carro: aviso chegou, km bateu com o painel.

## Entrega
App do tablet 1.0.38. Diagnóstico: `scripts/diagnostico-tanque.sh` e o registro `grep "carro:"`.
