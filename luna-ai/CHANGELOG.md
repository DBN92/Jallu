# O que mudou

## 2026-12
- Sistemas: chave para ligar e desligar cada serviço do servidor (só administrador), com confirmação; o que for desligado ali não volta sozinho nem gera aviso de queda.
- Tela inicial (Painel): barra com processador, memória, temperatura e disco do servidor rolando no topo; vem desligada, liga em Ajustes › Tema.
- Voz em tempo real: mostra "Ouvindo…" na hora e guarda o que você fala enquanto a conversa abre.
- App do tablet 1.0.39: "Oi, Luna, acende a luz" numa frase só vai direto para a voz em tempo real.
- Voz em tempo real: abre mais rápido depois do chamado, não responde à TV e mede os tempos no diagnóstico; TV no mudo segura a conversa inteira.
- Voz: nova animação Aurora (bolha de luz que muda de forma com a voz) no lugar do círculo, temas Painel e Céu.
- Voz em tempo real: depois de responder, a Luna espera 8 s por uma continuação e volta ao "Oi, Luna" (máximo 3 min por conversa).
- Voz: teste do Gemini Live (conversa por áudio em tempo real grátis do Google), ligado com `GEMINI_API_KEY` no `.env`.
- Voz: diagnóstico `scripts/diagnostico-voz.sh` (chamados, pedidos, tempo de resposta e da voz).
- Claude Code: comando `/pedido` (fluxo completo) e trava que exige ficha, histórico e portão de qualidade antes de entregar.
- Carro: aviso "Leitura feita e atualizada" no app Carro quando a ponte lê o carro ligado.
- Carro: tanque calculado para carros que não informam o nível; km atualizado sozinho pela ponte.
- Carro: foto do Peugeot 2008 com reflexo no chão; ícone do app com o leão da Peugeot.
- Ponte do carro (tablet 1.0.38): lê sozinha na chegada, conexão mais paciente, poupa a bateria.
- Luiza: importação das glicemias anotadas no caderno.
- Tablet: cursor no ar controlado por gestos (pinça para tocar).
