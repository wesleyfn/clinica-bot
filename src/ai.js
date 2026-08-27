const { GoogleGenAI } = require("@google/genai");
const { config } = require("./config");

const ai = new GoogleGenAI({
  apiKey: config.geminiApiKey,
});

const TAMANHO_LOTE = 40;

const MAX_TENTATIVAS = Number(process.env.AI_MAX_RETRIES || 5);

const BACKOFF_INICIAL = Number(process.env.AI_BACKOFF_MS || 5000);

const BACKOFF_MAXIMO = Number(process.env.AI_MAX_BACKOFF_MS || 120000);

/**
 * Espera X milissegundos.
 */
function esperar(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Obtém o tempo recomendado pelo Gemini
 * quando ele informa retryDelay.
 */
function obterRetryDelay(erro) {
  const mensagem = String(erro?.message || erro || "");

  /*
   * Exemplos:
   *
   * retryDelay: "16s"
   * retry in 16.816578582s
   * retry in 52.955559111s
   */

  const match = mensagem.match(
    /(?:retryDelay.*?["']?(\d+(?:\.\d+)?)s|retry in\s+(\d+(?:\.\d+)?)s)/i,
  );

  if (!match) {
    return null;
  }

  const segundos = Number(match[1] || match[2]);

  if (!Number.isFinite(segundos) || segundos <= 0) {
    return null;
  }

  return Math.ceil(segundos * 1000);
}

/**
 * Determina se vale a pena tentar novamente.
 */
function ehErroRetryavel(erro) {
  const mensagem = String(erro?.message || erro || "").toLowerCase();

  const codigo = erro?.code || erro?.status || erro?.error?.code;

  return (
    codigo === 429 ||
    codigo === 500 ||
    codigo === 502 ||
    codigo === 503 ||
    codigo === 504 ||
    mensagem.includes("429") ||
    mensagem.includes("500") ||
    mensagem.includes("502") ||
    mensagem.includes("503") ||
    mensagem.includes("504") ||
    mensagem.includes("resource exhausted") ||
    mensagem.includes("rate limit") ||
    mensagem.includes("unavailable") ||
    mensagem.includes("high demand") ||
    mensagem.includes("overloaded") ||
    mensagem.includes("temporarily")
  );
}

/**
 * Executa qualquer chamada ao Gemini
 * com retry e exponential backoff.
 *
 * TODAS as chamadas à IA devem passar
 * por esta função.
 */
async function chamarGeminiComRetry(funcao, descricao = "Gemini") {
  let ultimoErro;

  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
    try {
      console.log(
        `      🔄 ${descricao} — tentativa ${tentativa}/${MAX_TENTATIVAS}...`,
      );

      return await funcao();
    } catch (erro) {
      ultimoErro = erro;

      console.error(`      ⚠️ ${descricao} falhou:`, erro.message);

      /*
       * Se não é um erro temporário,
       * não adianta ficar tentando.
       */
      if (!ehErroRetryavel(erro) && tentativa >= MAX_TENTATIVAS) {
        throw erro;
      }

      if (!ehErroRetryavel(erro)) {
        /*
         * Para erros que não são de servidor,
         * ainda damos algumas tentativas.
         * Isso é útil para JSON inválido etc.
         */

        const espera = 3000;

        console.log(
          `      🔁 Resposta inválida. ` +
            `Tentando novamente em ${espera / 1000}s...`,
        );

        await esperar(espera);

        continue;
      }

      if (tentativa >= MAX_TENTATIVAS) {
        break;
      }

      /*
       * Primeiro tenta respeitar o tempo
       * informado pelo próprio Gemini.
       */
      const delayGemini = obterRetryDelay(erro);

      /*
       * Caso o Gemini não informe tempo,
       * usamos exponential backoff.
       */
      const delayBackoff = Math.min(
        BACKOFF_INICIAL * Math.pow(2, tentativa - 1),
        BACKOFF_MAXIMO,
      );

      let espera = delayGemini || delayBackoff;

      /*
       * Jitter de até 20%.
       *
       * Evita que múltiplas chamadas
       * aconteçam exatamente juntas.
       */
      const jitter = Math.random() * 0.2;

      espera = Math.ceil(espera * (1 + jitter));

      console.log(
        `      ⏳ Aguardando ` +
          `${Math.ceil(espera / 1000)}s antes da próxima tentativa...`,
      );

      await esperar(espera);
    }
  }

  throw new Error(
    `${descricao} falhou após ` +
      `${MAX_TENTATIVAS} tentativas: ` +
      `${ultimoErro?.message || "erro desconhecido"}`,
  );
}

/**
 * Remove Markdown da resposta.
 */
function limparResposta(texto) {
  return String(texto || "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

/**
 * Converte a resposta em JSON.
 */
function extrairJSON(texto) {
  const limpo = limparResposta(texto);

  try {
    return JSON.parse(limpo);
  } catch (_) {
    // tenta encontrar JSON dentro da resposta
  }

  const primeiroObjeto = limpo.indexOf("{");

  const ultimoObjeto = limpo.lastIndexOf("}");

  if (primeiroObjeto !== -1 && ultimoObjeto > primeiroObjeto) {
    try {
      return JSON.parse(limpo.substring(primeiroObjeto, ultimoObjeto + 1));
    } catch (_) {}
  }

  const primeiroArray = limpo.indexOf("[");

  const ultimoArray = limpo.lastIndexOf("]");

  if (primeiroArray !== -1 && ultimoArray > primeiroArray) {
    return JSON.parse(limpo.substring(primeiroArray, ultimoArray + 1));
  }

  throw new Error("Gemini retornou JSON inválido.");
}

/**
 * Normaliza um nome no próprio código.
 *
 * Exemplo:
 *
 * "JOÃO DA SILVA"
 * →
 * "João Da Silva"
 */
function formatarNome(nome) {
  if (typeof nome !== "string") {
    return null;
  }

  const texto = nome.normalize("NFC").trim().replace(/\s+/g, " ");

  if (!texto) {
    return null;
  }

  return texto
    .toLocaleLowerCase("pt-BR")
    .split(" ")
    .map((parte) => {
      if (!parte) {
        return "";
      }

      return parte.charAt(0).toLocaleUpperCase("pt-BR") + parte.slice(1);
    })
    .join(" ");
}

/**
 * Prepara os eventos enviados para a IA.
 */
function prepararEventos(eventos) {
  return eventos.map((evento) => ({
    id: evento.id,

    summary: evento.summary || "",

    date: evento.date || null,

    status: evento.status || "confirmed",
  }));
}

/**
 * Interpreta um lote de eventos.
 */
async function interpretarLote(eventos) {
  const prompt = `
Você é responsável por identificar pacientes
em uma agenda de clínica.

A agenda é preenchida MANUALMENTE por várias
pessoas e NÃO possui padrão.

Sua tarefa é separar:

1. EVENTOS DE PACIENTES
2. EVENTOS QUE NÃO SÃO PACIENTES

É MUITO IMPORTANTE NÃO INVENTAR PACIENTES.

Considere como paciente somente quando o texto
indicar razoavelmente que existe uma pessoa
que teve ou terá atendimento na clínica.

Ignore completamente coisas como:

- reuniões
- pagamentos
- tarefas administrativas
- lembretes internos
- feriados
- bloqueios de agenda
- horários reservados sem paciente identificável
- anotações de funcionários
- limpeza
- manutenção
- almoço
- intervalos
- mensagens internas
- procedimentos sem nome de pessoa
- textos que não parecem nomes de pessoas

Se houver dúvida real se o evento representa
um paciente, prefira:

"isPatient": false

NÃO transforme o nome de um procedimento em
nome de paciente.

EXTRAIA:

{
  "id": "ID ORIGINAL",
  "isPatient": true,
  "name": "Nome da pessoa",
  "phone": "telefone somente números ou null",
  "status": "attended|scheduled|cancelled|unknown",
  "confidence": 0.95
}

Para eventos que NÃO são pacientes:

{
  "id": "ID ORIGINAL",
  "isPatient": false,
  "name": null,
  "phone": null,
  "status": "unknown",
  "confidence": 0.98
}

REGRAS PARA NOMES:

- O campo "name" deve conter SOMENTE o nome
  da pessoa.
- Remova idade.
- Remova horário.
- Remova códigos.
- Remova códigos de procedimento.
- Remova informações administrativas.
- Remova nomes de procedimentos.
- Remova observações.
- Não invente sobrenomes.
- Não transforme uma palavra qualquer em nome.
- Preserve acentos quando existirem.
- O nome deve ser um nome de pessoa plausível.

TELEFONES:

"73 88656730"
"7388656730"
"557388656730"
"+55 (73) 8865-6730"

podem representar o mesmo telefone.

Retorne o telefone somente com números.

NUNCA invente um telefone.

IMPORTANTE:

- Deve existir exatamente um resultado para cada evento.
- O "id" deve ser exatamente o ID recebido.
- Não altere os IDs.
- Não adicione explicações.
- Não use Markdown.
- Responda SOMENTE JSON válido.
- "name" deve ser null quando isPatient=false.
- deve reconhecer erros de digitação e colocar os nomes lado a lado (Valentina/Vallentina e 5573991995748/557399999896); se 8 números são iguais (os 8 últimos) então ele deve ser o critério principal positivo para a review, pois os numeros iniciais (o DDD do pais e o DDD da região) podem estar presentes e devem ser desconsiderados nas reviews. deve reconhecer quando são dois nomes (normalmente tem a conjunção "e" ou uma virgula); deve reconhecer o caso da helena e da isabel, se a helena já apareceru e depois apareceu com a isabel, então o registro da helena deve ser atualizado;

EVENTOS:

${JSON.stringify(prepararEventos(eventos))}
`;

  const response = await chamarGeminiComRetry(
    () =>
      ai.models.generateContent({
        model: config.geminiModel,
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          temperature: 0,
        },
      }),
    "Interpretação do lote",
  );

  let resultados = extrairJSON(response.text);

  if (!Array.isArray(resultados)) {
    throw new Error("Gemini não retornou um array.");
  }

  // Blelta de segurança caso a IA mande itens a mais ou a menos por desatenção
  if (resultados.length !== eventos.length) {
    console.warn(
      `⚠️ Atenção: O Gemini retornou ${resultados.length} itens para um lote de ${eventos.length}. Reorganizando por ID...`,
    );

    const mapaResultados = new Map();
    resultados.forEach((r) => {
      if (r && r.id) mapaResultados.set(String(r.id), r);
    });

    resultados = eventos.map((ev) => {
      const idStr = String(ev.id);
      if (mapaResultados.has(idStr)) {
        return mapaResultados.get(idStr);
      }
      // Fallback caso o ID venha corrompido ou ausente
      return {
        id: ev.id,
        isPatient: false,
        name: null,
        phone: null,
        status: "unknown",
        confidence: 0,
      };
    });
  }

  /*
   * Normalização final.
   *
   * Mesmo que a IA retorne:
   *
   * JOAO DA SILVA
   *
   * o banco recebe:
   *
   * Joao Da Silva
   */
  return resultados.map((resultado) => {
    if (resultado.isPatient && resultado.name) {
      resultado.name = formatarNome(resultado.name);
    } else {
      resultado.isPatient = false;

      resultado.name = null;

      /*
       * Se não é paciente,
       * telefone também não interessa.
       */
      resultado.phone = null;
    }

    return resultado;
  });
}

/**
 * Processa todos os eventos em lotes.
 */
async function interpretarEventos(eventos) {
  if (!eventos || eventos.length === 0) {
    return [];
  }

  const resultados = [];

  const totalLotes = Math.ceil(eventos.length / TAMANHO_LOTE);

  console.log(
    `🤖 Processando ${eventos.length} eventos ` +
      `em ${totalLotes} lotes de até ${TAMANHO_LOTE}...`,
  );

  for (let i = 0; i < eventos.length; i += TAMANHO_LOTE) {
    const lote = eventos.slice(i, i + TAMANHO_LOTE);

    const numeroLote = Math.floor(i / TAMANHO_LOTE) + 1;

    console.log(
      `\n   🔎 Lote ${numeroLote}/${totalLotes} ` +
        `(${lote.length} eventos)...`,
    );

    const interpretados = await interpretarLote(lote);

    resultados.push(...interpretados);

    console.log(`   ✅ Lote ${numeroLote}/${totalLotes} concluído.`);
  }

  console.log(
    `\n🧠 Interpretação concluída: ` +
      `${resultados.length}/${eventos.length} eventos.`,
  );

  return resultados;
}

/**
 * Compara um registro com pacientes
 * candidatos.
 *
 * Também passa pelo MESMO mecanismo
 * de retry.
 */
async function compararPaciente(registro, candidatos) {
  const prompt = `
Determine se o registro abaixo pertence
a um dos pacientes candidatos.

REGISTRO:

${JSON.stringify(registro)}

CANDIDATOS:

${JSON.stringify(candidatos)}

Considere:

- diferenças entre maiúsculas/minúsculas;
- acentos;
- espaços;
- abreviações;
- pequenas diferenças no nome;
- telefone com ou sem código 55;
- espaços no telefone;
- parênteses;
- hífens.

Exemplo:

73 88656730

e

557388656730

podem representar o mesmo telefone brasileiro.

NÃO associe pessoas diferentes somente
porque os nomes são parecidos.

Responda SOMENTE:

{
  "samePatient": true,
  "patientId": "patient_000001",
  "confidence": 0.95,
  "reason": "motivo curto"
}

ou:

{
  "samePatient": false,
  "patientId": null,
  "confidence": 0.20,
  "reason": "motivo curto"
}
`;

  const response = await chamarGeminiComRetry(
    () =>
      ai.models.generateContent({
        model: config.geminiModel,

        contents: prompt,

        config: {
          responseMimeType: "application/json",

          temperature: 0,
        },
      }),

    "Comparação de paciente",
  );

  return extrairJSON(response.text);
}

module.exports = {
  interpretarEventos,
  compararPaciente,
  chamarGeminiComRetry,
  formatarNome,
};
