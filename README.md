# Clínica Recall Bot — versão final

O bot constrói um banco a partir do Google Calendar, usa Gemini para interpretar a agenda sem padrão, mantém histórico de visitas e envia à secretária uma lista de pacientes cuja última visita foi há 6 meses ou mais.

## Regra de lembrete

A secretária lembra cada paciente **uma única vez por cada visita de referência**.

Se o paciente já foi enviado à secretária por causa da visita de 23/02/2026, ele não aparece novamente no dia seguinte.

Se o paciente voltar em 10/09/2026, essa nova visita passa a ser a última visita. Depois de outros 6 meses ele poderá entrar novamente.

Não existem estados `contacted`, `no_response`, etc. porque a secretária confirmou que não precisa desse fluxo.

## Arquivos

- `patients.json`: cadastro dos pacientes.
- `visits.json`: histórico das visitas.
- `recalls.json`: quais pacientes já foram enviados à secretária e qual visita originou o lembrete.
- `reviews.json`: casos ambíguos para revisão.
- `events.json`: eventos originais + interpretação da IA.
- `state.json`: estado da sincronização do Google Calendar.

## Instalação

```bash
npm install
```

Copie `.env.example` para `.env`, coloque `credenciais.json` na raiz e configure a chave Gemini, calendário e telefone da secretária.

Se já possui sessão Baileys, copie `auth_info_baileys/` para a raiz.

## Primeiro passo

```bash
node bot.js setup
```

O setup busca os últimos 2 anos e **não envia WhatsApp**. Confira os JSON em `data/` antes de automatizar.

Depois teste:

```bash
node bot.js report
```

Sincronização posterior:

```bash
node bot.js sync
```

Produção:

```bash
node bot.js run
```

## Matching

1. telefone normalizado;
2. nome normalizado;
3. candidatos por similaridade;
4. Gemini somente para casos ambíguos;
5. baixa confiança vai para `reviews.json`.

Exemplos de telefone equivalentes:

`73 88656730`, `(73) 88656-730`, `557388656730`, `+55 73 88656-730`.

## Regra dos 6 meses

O bot NÃO procura consultas exatamente 6 meses atrás. Ele pega a última visita de cada paciente e compara com hoje menos 6 meses.

## WhatsApp

O `whatsapp.js` usa Baileys, mantém sessão em `auth_info_baileys/`, valida o número da secretária e só registra os recalls depois que o envio retorna sucesso.

Se o WhatsApp falhar, os pacientes continuam pendentes para o próximo relatório.

## Automação

Linux cron, segunda a sexta às 08:00:

```cron
0 8 * * 1-5 cd /CAMINHO/clinica-recall-bot && /usr/bin/node bot.js run >> bot.log 2>&1
```

Windows: Agendador de Tarefas, programa `node.exe`, argumentos `C:\caminho\clinica-recall-bot\bot.js run`.

## Importante sobre visita

Google Calendar registra eventos/agendamentos; isso não prova necessariamente comparecimento. As variáveis `COUNT_SCHEDULED_AS_VISIT` e `COUNT_UNKNOWN_AS_VISIT` permitem ajustar esse comportamento depois que observarmos os padrões reais da clínica.

## Segurança

Não publique `.env`, `credenciais.json`, `auth_info_baileys/` ou `data/*.json`.
