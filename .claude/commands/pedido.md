---
description: Roda o fluxo completo de PM + Tech Lead para um pedido (registrar, planejar, testar, portão, documentar, entregar)
argument-hint: o que você quer (ex.: mostrar a pressão dos pneus no card do carro)
---

Pedido do Daniel: $ARGUMENTS

Siga o fluxo do `CLAUDE.md` inteiro, nesta ordem, sem pular etapas:

1. **Entender.** Se o pedido estiver ambíguo, faça UMA pergunta objetiva e pare até a resposta.
2. **Registrar.** Use o agente `product-manager` para criar a ficha em `luna-ai/docs/produto/pedidos/`
   (modelo `docs/produto/modelos/pedido.md`) e a linha em `PEDIDOS.md`: problema, critérios de aceite,
   fora de escopo, UX/CX e como medir o sucesso.
3. **Planejar.** Use o agente `tech-lead` em modo plano: arquivos afetados, riscos (segurança, privacidade,
   desempenho), testes que provam que funciona. Grave o plano na ficha. Troca de arquitetura vira ADR.
4. **Prévia.** Se mexer em tela, faça a prévia (tablet 1280x800 e iPhone 393x852, skill `luna-painel`)
   e pare até o "pode seguir".
5. **Implementar com testes.** Teste novo para lógica nova; bug corrigido ganha teste que falhava antes.
6. **Portão.** `bash luna-ai/scripts/qualidade.sh`. Tocou login, rede, arquivos, entrada do usuário, IA ou
   dados pessoais: rode também `/security-review`. Use o agente `tech-lead` em modo revisão e corrija
   o que for "bloqueia".
7. **Documentar.** Agente `product-manager`: ficha (status, o que foi feito, como testar), `PEDIDOS.md`,
   `CHANGELOG.md` e docs técnicas afetadas.
8. **Entregar.** Commit e push; resumo curto em pt-BR com: o que mudou, **testado no simulador** ×
   **falta testar no aparelho**, riscos conhecidos e o comando de atualização.

A trava automática (hook Stop) confere os passos 6 e 7 antes de você terminar.
