# DESIGN.md · Olhar — Sistema Clínico (Instituto do Olhar)

> Se este arquivo e o código discordarem, o código vence até Geandré decidir. Registre o conflito em Perguntas abertas.
> Vale só para o sistema clínico do Instituto do Olhar (Garanhuns). Nunca misturar com a Ótica São Geraldo (Lajedo).

## Produto
PWA clínico em HTML único (`index.html`), publicado no Cloudflare Pages e instalado no Edge. Dois perfis entram pela mesma
tela: Secretaria (agenda, pacientes, caixa, CRM) e Optometria (prontuário, receitas, documentos, simuladores). Uso em
notebook no consultório, com saída HDMI para TV em momentos de demonstração ao paciente (assumed: tablet também aparece no texto do PIN).
Tarefa principal da tela de login: entrar no perfil certo, com PIN, em poucos segundos.

## Público e voz
Usuários internos: Geandré (optometrista) e a secretária. Português do Brasil, linguagem clínica, frases curtas.
Datas 18/11/2026, horas 14h30, dinheiro R$ 1.250,00.

## Clima
Palavras: premium. Nunca como: (a definir — Perguntas abertas).

## Marca
Fonte do design system: `index.html` › bloco `:root` (tokens `--pri`, `--o`, `--gold`, `--cyan`, `--bg*`, `--tx*`, `--bdr*`,
`--red/--wn/--grn`, `--sh/--sh2`, `--r/--r2/--r3`, `--font*`) e o tema escuro em `[data-theme="dark"]`.
Nome no app: Instituto do Olhar.
Paleta da identidade: azul #1e2d68, marrom suave #c4966e, ciano #cde7f1, cinza #cfd5d9, branco.
Símbolo: dial em C de Landolt. Assinatura verbal: "Cuidado humano para a sua visão". Tipografia da marca: Outfit.
Ícones: Phosphor Regular 2.1.1, só ele, em SVG embutido (sem CDN e sem fonte de ícones). Marcação: `<i class="ic-ph ph-NOME"></i>`; o script no `<head>` (dicionário `P`) desenha o SVG. Ícone novo precisa entrar no dicionário, senão o console avisa "Ícone Phosphor ausente". Emoji não é ícone no app.

## Referências
- (nenhuma informada — Perguntas abertas)

## Restrições
Desktop/notebook primeiro (1280 px) no Edge como PWA; deve funcionar em tablet (assumed). Fonte Outfit servida localmente (`/fonts`), sem depender de CDN. Temas claro (padrão) e escuro.
Modo "conforto" ativado por padrão (classe `conforto` no `<html>`). WCAG AA. Movimento só em confirmações (assumed).

## Registro de decisões
- 2026-11-18 — Setup feito em modo "skip" a pedido de Geandré — ele quis ir direto ao redesenho do login.
- 2026-11-18 — Primeira tela a redesenhar: tela de login (escolha de perfil + PIN) — escolha de Geandré.
- 2026-11-18 — Guia do design system adiado; desenhar direto com os tokens do `:root` — aprovado por Geandré ("SIM").
- 2026-11-18 — Login em tela dividida: painel da marca em `--io-navy` (símbolo, assinatura, frase do dia) + painel de ação claro — a marca fica presente sem disputar com a escolha de perfil. Quadros em `design/1-login/`.
- 2026-11-18 — Saudação neutra até escolher o perfil; nome só depois — a secretária era saudada como Geandré.
- 2026-11-18 — PIN, primeiro acesso, código de recuperação e sessão bloqueada no próprio painel, não em pop-up — menos camadas; o bloqueio cobre o prontuário aberto.
- 2026-11-18 — Fonte Outfit e ícones Phosphor Bold embutidos (sem CDN) no login — é o que os tokens pedem e a tela não muda sem internet.
- 2026-11-18 — Mensagens de erro com altura reservada (2 linhas) e botões de largura fixa — nada pula ao errar o PIN ou ao verificar.
- 2026-11-18 — Nome da marca no app: "Instituto do Olhar" — decisão de Geandré; é o que o código já usa.
- 2026-11-18 — Perfil da optometria aparece como "Geandré", sem "Dr." — decisão de Geandré; alinha com as peças do consultório.
- 2026-11-18 — Fonte do app: Outfit (como nos tokens) — decisão de Geandré; corrigir o carregamento, que hoje só traz Inter.
- 2026-11-18 — Paleta única: `--io-navy/--io-gold/--io-sky` passam a #1e2d68/#c4966e/#cde7f1 (iguais a `--pri/--gold/--cyan`), `--io-navy-dark` = #152150 (= `--prid`), theme-color #1e2d68 — decisão de Geandré ("a nova cor"); afeta login, logo da barra lateral, títulos de página no tema claro e tela de chamada.
- 2026-11-18 — Login v2 aplicado no app (`index.html`, build v46; service worker v34; Outfit local em `/fonts`) — aprovado por Geandré para a `main`.
- 2026-11-18 — Cartão de perfil sem animação de subida no hover; só a borda escurece — movimento só onde ajuda.
- 2026-11-30 — Ícones passam de Phosphor Bold (fonte via CDN) para Phosphor Regular em SVG embutido; emoji e glifos usados como ícone (estados vazios, avisos, editor de texto, botões de excluir/editar, tema, busca) trocados por Phosphor; prioridade do CRM vira marcador de cor; "Óticas Parceiras" ganha ícone próprio (aperto de mãos) — decisão de Geandré ("confio no seu bom gosto"). Build v47, service worker v35.
- 2026-12-06 — Onda 1 (build v50): pacotes de terapia visual com sessões e parcelas; Receber com Pix QR (BR Code estático gerado no aparelho), troco e recibo A4; caixa do dia por forma de pagamento; sala de espera na agenda ligada à Chamada; aviso de conflito de horário; Recuperação (faltas, retornos, pacotes parados, parcelas vencidas, leads parados) com WhatsApp pronto; Tarefas da recepção alimentadas pelo Desfecho da consulta; lista de problemas no prontuário; exportar dados do paciente (LGPD) e arquivar em vez de apagar quem tem histórico. Ícones novos no dicionário P: qr-code, receipt, whatsapp-logo, archive, coins, arrow-counter-clockwise, gear-six, flag, calendar-plus. `td()` passa a usar a data local (antes virava o dia às 21h). `td.acts` volta a ser célula de tabela (o flex desalinhava as linhas de todas as tabelas). Pedido de Geandré ("Faça a onda 1").
- 2026-12-06 — Onda 2 (build v51): contas individuais por cima do PIN do perfil ("Quem está usando?", PIN pessoal opcional com hash PBKDF2; entra direto quando o perfil tem uma pessoa só sem PIN; pergunta de novo depois do bloqueio por inatividade); registro de acessos na nuvem só de acréscimo (`/api/acessos`, sem nome de paciente); anexos cifrados no aparelho com chave guardada no banco cifrado e cópia na nuvem em pedaços conferidos por SHA-256 (`/api/anexos`); exames e encaminhamentos com chegada registrada pela recepção e avaliação só pela optometria (a recepção vê situação e recado, nunca o resultado). Telas novas: Exames (nos dois perfis) e Equipe e acessos (optometria). Corrigido: ao trocar de perfil, a página do perfil anterior ficava ativa por baixo. Pedido de Geandré ("Faça a onda 2").
- 2026-12-06 — Onda 3 (build v52, service worker v40): Portal do paciente com links pessoais pelo WhatsApp — confirmação e troca de horário com convite .ics, pré-anamnese para os pais cifrada no celular do paciente (RSA-OAEP 3072 + AES-GCM; chave privada no banco cifrado), proposta de tratamento com aceite e Pix da 1ª parcela, escolha de horário só para retorno e terapia, com sinal no Pix. O servidor (`/api/paciente`) guarda só o hash do token, mostra só primeiro nome, data, hora e tipo, reserva horários para evitar duas marcações no mesmo bloco e nunca altera cadastro: a recepção revisa e aplica. Páginas públicas novas: `paciente.html`, `termos.html`, `privacidade.html` (sem indexação, CSP própria). Primeira consulta fica fora do agendamento pelo link de propósito. Pedido de Geandré ("Faça onda 3").
- 2026-12-27 — Onda 4 (build v53, service worker v41): v52 unida à v51 da `main` (correção da data de nascimento mantida); datas lidas no fuso local (`dl()`), porque lançamentos do dia 1º caíam no mês anterior e o dia virava às 21h; Painel de KPIs vira Painel de gestão: faltas, ocupação (minutos agendados ÷ expediente de Portal do paciente → Configurar), tempo de espera e de consulta (toques da sala de espera), rosca de desfecho, tipos, evolução do ano, quem faltou e atalho para Recuperação. Referência = média dos 3 meses anteriores, sem meta inventada. Ticket médio passa a dividir só pelas consultas realizadas.

## Perguntas abertas
- O que a tela nunca deve parecer? (o "nunca como" do clima)
- Referências de que ele gosta, com o que pegar e o que evitar de cada uma.
- O design system não tem tokens de tipo nem de espaçamento: os tamanhos em px do login seguem o padrão do app. Criar a escala via craft-system.
- Não há tabela de estados (hover, foco, desativado…) no design system: os estados do login estão na folha `1.1-login-states-interaction.html` até virarem regra do sistema.
- O texto do código de recuperação fala em "tablet": o sistema também roda em tablet?
