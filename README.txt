Substitua os arquivos correspondentes em src/.

.env recomendado:
AI_MAX_RETRIES=5
AI_BACKOFF_MS=5000
AI_MAX_BACKOFF_MS=120000

IMPORTANTE: a lógica de 2 pessoas no mesmo evento exige que o código que consome interpretarEventos percorra resultado.people e chame resolverPaciente uma vez para cada pessoa. Não trate mais o resultado do evento como um único paciente.

A comparação de telefone usa sempre os 8 últimos dígitos como critério forte, ignorando DDI/DDD. O retry respeita retryDelay informado pelo Gemini e usa exponential backoff + jitter quando ele não informa o tempo.
