# Plano de melhorias do Domo (uso pessoal, Casa E)

Contexto: o Domo é para a nossa casa, não para vender. Ficam de fora multi-casa, licenças, instalador e preços.
Contam a segurança (há convidados no Wi-Fi e vai haver telemóveis), a fiabilidade (é a casa a sério) e a sensação
de produto bem feito. Origem: revisões de produto, engenharia/segurança e UX de 2026-12-18.

Ordem: **1 Segurança → 2 Visual → 3 Telemóvel → 4 Documentação e dívida técnica.**
Cada passo fecha com testes (`npm test`), commit e push; o que só se vê no tablet fica marcado "confirmar no tablet".

---

## Fase 1 — Segurança e fiabilidade (antes de pôr telemóveis na rede)

Problemas verificados: qualquer aparelho no Wi-Fi destranca a porta com um POST; `/admin` aberto sem `ADMIN_PIN`;
texto de nomes/histórico entra no HTML sem escapar; escrita de `local.json` não é atómica; sem validação de `Host`;
SSE sem limite; religação à SmartThings pode demorar 30 min.

| # | Passo | Detalhe |
|---|---|---|
| 1.1 | Escrita atómica | `lib/atomic.js`: escreve `.tmp`, `fsync`, `rename`, guarda `.bak`. No arranque, ficheiro estragado → tenta `.bak`, senão renomeia para `.corrupt-<data>` e avisa no registo. Usado por `local.json`, `settings.json`, `auth.json`. |
| 1.2 | Cabeçalhos e `Host` | `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, CSP (`object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `form-action 'self'`, `connect-src 'self'`). `Host` tem de ser localhost, IP da LAN, `ALLOWED_HOSTS` ou nome da máquina (421 se não). |
| 1.3 | Emparelhamento | `lib/auth.js`. PIN da casa (`ADMIN_PIN` ou gerado e guardado em `config/auth.json`, mostrado no terminal). Cada tablet/telemóvel emparelha uma vez (PIN + nome) e recebe um token (cookie `HttpOnly`, `SameSite=Strict`, só o hash fica no servidor). Sem token: 401 em tudo o que é `/api/*` (exceto `/api/health` e o emparelhamento). O próprio PC (localhost) é de confiança. Limite de tentativas (5 falhas → 60 s) por IP. |
| 1.4 | Quem abre portas | Cada aparelho emparelhado tem `secure` (pode abrir porta/portão): ligado nos tablets, desligado nos telemóveis até o ativares no `/admin`. Porta e portão continuam com toque longo. |
| 1.5 | `/admin` fecha por defeito | Leituras exigem aparelho emparelhado; escritas exigem também o PIN (`x-admin-pin`). Sem PIN configurado não há admin. Lista de aparelhos emparelhados com "Revogar" e "Pode abrir portas". Token dos ganchos só com PIN. |
| 1.6 | XSS no cliente | `esc()` partilhado em tudo o que vem do servidor, SmartThings ou HA e entra por `innerHTML` (cartões, opções, avisos, ficha, histórico, etiquetas). |
| 1.7 | Limites | Máx. 20 ligações SSE, `: ping` a cada 25 s; histórico da SmartThings com pedido partilhado em curso e limite por aparelho; corpo demasiado grande → 413. |
| 1.8 | Fiabilidade SmartThings | Espera máxima entre religações: 2 min (era 30). Enquanto desligada, os aparelhos da SmartThings ficam `offline` em vez de mostrarem estado velho. |
| 1.9 | Testes | Emparelhamento (401, PIN errado, limite, token válido), `secure`, `Host` inválido, escrita atómica, `esc`. |
| 1.10 | HTTPS (fica à parte) | Proxy local (Caddy) com certificado da casa; necessário para o Wake Lock e instalar no iPhone. Depende de decidires o nome da casa (ex. `domo.local`). |

## Fase 2 — Visual e usabilidade (tablet)

Do relatório de UX: o estado vazio parece "em construção"; texto pequeno; cenas cortadas; nomes em inglês.

| # | Passo | Detalhe |
|---|---|---|
| 2.1 | Estado vazio elegante | Piso sem aparelhos: cartão da divisão ("Hall · Garagem — nada para controlar aqui") em vez de "Dispositivos 0"; painel à altura do conteúdo; sem cartão de clima sem sensor; pílula do solar só quando há inversor. |
| 2.2 | Cenas | Nome numa linha, sem "Cena da SmartThings" repetido, altura mínima, feedback "a executar…". |
| 2.3 | Nomes em português | "Living Room Curtain" → "Cortina da sala", "Suite Curtain" → "Cortina da suíte", "Tv Suite" → "TV da suíte"; ícones por tipo; sem "· virtual". |
| 2.4 | Legibilidade | Texto secundário ≥ 0,9 rem, `--muted` mais forte, alvos de toque ≥ 44 px (✕ da ficha, −/+). |
| 2.5 | Feedback de comandos | Botão em "a enviar…" (a TV demora até 40 s), anti-duplicado, motivo da falha no aviso, aviso visível se o servidor cai. |
| 2.6 | Offline | Aparelho offline fica discreto no fim da lista, com o motivo. |
| 2.7 | Animais | No tablet sem etiqueta permanente (só ao toque); são simulados. |
| 2.8 | Modo ambiente | Só relógio, meteorologia e estado da casa (porta/portão); sem widgets vazios; relógio com deslocação mínima contra burn-in. |

## Fase 3 — Telemóvel (Samsung Flip 5 e iPhone 13 Pro Max, sempre pelo browser)

| # | Passo | Detalhe |
|---|---|---|
| 3.1 | Layout vertical | 3D no topo (~55 %), seletor de pisos por baixo (≥ 44 px), painel arrastável com 3 alturas (cenas e acesso rápido → aparelhos do piso → clima). Respeita `safe-area`. |
| 3.2 | Modo leve | DPR ≤ 2, sem AO nem sombras dinâmicas, animais desligados, etiquetas só do piso ativo (máx. 6), render parado com o separador oculto. |
| 3.3 | O que não existe | Modo ambiente, `?posicionar`, `/admin`, energia detalhada, painel de animais, controlo de máquinas. |
| 3.4 | Flip 5 | Aberto: igual ao iPhone. Dobrado (ecrã de capa): só cenas, porta/portão e luzes principais, sem 3D. |
| 3.5 | PWA | `manifest` com `display: standalone` e `orientation: any`; meta Apple para o iPhone; zoom do sistema permitido; campos a 16 px. |
| 3.6 | Segurança no telemóvel | Emparelhado uma vez; abrir porta/portão só se o admin ativar `secure` nesse telemóvel e sempre com toque longo. |

## Fase 4 — Documentação e dívida técnica

| # | Passo | Detalhe |
|---|---|---|
| 4.1 | README | Corrigir (a SmartThings tem comandos; emparelhamento; telemóvel; `?posicionar`; o que está fora do tablet). |
| 4.2 | Notas de operação | Como emparelhar, revogar, repor o PIN, renovar o login da SmartThings, cópia de segurança de `config/`. |
| 4.3 | Cópias automáticas | Cópia diária de `config/` (sem `st-profile`) com as últimas 7. |
| 4.4 | Código | Partir `app.js` em módulos pelos que já são independentes (`esc`/`api`, animais, ficha); retirar código só de demonstração. |
| 4.5 | Testes | Cobrir `stCheckCommand`, limites do corpo e `/api/pin` além dos já existentes. |

## Fora de âmbito (decidido)

Multi-casa, licenças, instalador, preços, assistente de voz, acesso de fora de casa (se vier, será por VPN, não por portas abertas).

## Estado (18/12/2026)

- **Fase 1 (segurança):** feita, menos 1.10 (HTTPS), que depende do nome da casa na rede.
- **Fase 2 (visual):** feita (estado vazio, cenas, nomes em português, legibilidade, avisos de comando).
- **Fase 3 (telemóvel):** feita (layout vertical, painel arrastável, 3D leve, Flip dobrado). Falta testar nos aparelhos reais.
- **Fase 4:** README corrigido, tabela de operação e cópia diária da config feitas. **Por fazer:** partir o `app.js` em módulos
  (3700 linhas; é refatoração grande e sem testes de interface, por isso fica para uma sessão própria).
