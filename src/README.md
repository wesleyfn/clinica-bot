# Clínica Bot — versão organizada

## Arquivos

- `normalize.js`: normalização de nomes e telefones.
- `config.js`: configuração e validação do `.env`.
- `store.js`: banco JSON.
- `ai.js`: Gemini, interpretação dos eventos e retry/backoff.
- `patients.js`: identificação e matching dos pacientes.
- `processarEventos.js`: liga os eventos às pessoas e registra visitas.

## Regras de matching

1. Os 8 últimos dígitos do telefone são o critério positivo mais forte.
2. DDI e DDD são ignorados na comparação.
3. Nome normalizado exatamente igual é aceito.
4. Nomes parecidos podem ir para a IA.
5. Sem confiança suficiente, o registro vai para `reviews`.
6. Não é criado um paciente novo quando já existe um candidato incerto.
7. `Helena e Isabel` vira duas pessoas.
8. O nome armazenado é formatado como `Nome Sobrenome`.
9. A grafia original pode ficar em `aliases`.

## Retry da IA

Toda chamada ao Gemini passa por `chamarGeminiComRetry()`.

O retry:
- respeita `retryDelay` enviado pela API quando disponível;
- usa exponential backoff;
- adiciona jitter;
- trata 429, 500, 502, 503 e 504;
- limita o tempo máximo de espera.

## Importante

O fluxo do bot deve ser:

1. Buscar eventos no Google Calendar.
2. `interpretarEventos(eventos)`.
3. `processarEventos(db, eventos, resultadosIA)`.
4. `salvarBanco(db)`.

Não chame `resolverPaciente()` diretamente uma vez por evento.
Ele deve ser chamado uma vez por pessoa encontrada em `people[]`.
