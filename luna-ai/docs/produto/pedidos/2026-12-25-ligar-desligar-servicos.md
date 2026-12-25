# Ligar e desligar os serviços do servidor

- **Data:** 2026-12-25 · **Status:** publicado; falta testar no iPhone · **Projeto:** luna-ai
- **Pedido (palavras do Daniel):** "na luna conseguimos incluir um botao liga e desliga de cada serviço?" · "a ideia seria ligar e desligar os serviços no servidor"

## Problema
Depois de uma queda de energia, cinco containers não voltaram e só dava para religar pelo terminal.

## Critérios de aceite
- [x] Tela Sistemas mostra cada serviço com a situação real e uma chave.
- [x] Só administrador, com sessão da tela e CSRF. A IA e a voz não têm essa ferramenta.
- [x] Desligar pede confirmação; BeeMash e Vaultwarden pedem o nome. Tailscale e AdGuard só aparecem.
- [x] O que foi desligado não volta após reinício e não gera aviso de queda; o que foi ligado volta.
- [x] A webcam do SmartWaiter fica de fora.

## Plano técnico (Tech Lead)
- A Luna continua sem privilégio e sem o socket do Docker. O ajudante `infra/controle/luna-controle.py` roda como root num socket local, só aceita o usuário `luna` e só "listar" e "ligar/desligar" de uma lista fixa no próprio arquivo.
- Exceção à regra do CLAUDE.md "nada de Docker para a Luna ou mexer nos contêineres do Home Assistant": aceita pelo Daniel em 2026-12-25, incluindo o Home Assistant.
- Risco: quem entrar como administrador na Luna pode desligar os serviços da lista. Não consegue criar, apagar nem alterar containers, exceto a política de reinício ao ligar.
- Desfazer: `systemctl disable --now luna-controle`; a tela mostra "não está respondendo" e o resto segue igual.
- Testes: `apps/api/tests/control.test.ts` (inclui o ajudante com um Docker falso) e `ServiceControl.test.tsx`.

## Falta testar
- A chave na tela, no iPhone e no tablet. O ajudante já desligou e ligou o OpenSpeedTest de verdade.

## Histórico
- 2026-12-25 — criado e implementado.
- 2026-12-25 — publicado. Voltar atrás: `/DATA/AppData/luna-ai/backups/antes-ligar-desligar-2026-12-25` (api-dist, web-dist).
