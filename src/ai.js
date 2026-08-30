const fs = require("fs");
const path = require("path");
const { GoogleGenAI } = require("@google/genai");
const { config } = require("./config");

const ai = new GoogleGenAI({
  apiKey: config.geminiApiKey,
});

const TAMANHO_LOTE = 40;
const DELAY_ENTRE_LOTES = 4000;
const MAX_TENTATIVAS = 7;
const BACKOFF_INICIAL = 8000;
const MAX_BACKOFF = config.aiMaxBackoffMs || 120000;
const ARQUIVO_PROGRESSO = path.join(__dirname, "progresso_bot.json");

function esperar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ehErroRetryavel(erro) {
  const msg = String(erro?.message || erro || "").toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("500") ||
    msg.includes("503") ||
    msg.includes("rate limit") ||
    msg.includes("resource exhausted") ||
    msg.includes("fetch failed") ||
    msg.includes("undici") ||
    msg.includes("unavailable")
  );
}

async function chamarGeminiComRetry(funcao, descricao = "Gemini") {
  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
    try {
      return await funcao();
    } catch (erro) {
      if (!ehErroRetryavel(erro) || tentativa === MAX_TENTATIVAS) throw erro;

      const espera = Math.min(
        BACKOFF_INICIAL * Math.pow(2, tentativa - 1),
        MAX_BACKOFF,
      );
      console.log(
        `      ⏳ ${descricao} caiu no erro de rede. Tentativa ${tentativa}/${MAX_TENTATIVAS}. Reconectando em ${espera / 1000}s...`,
      );
      await esperar(espera);
    }
  }
}

function extrairJSON(texto) {
  const limpo = String(texto || "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(limpo);
  } catch (_) {}

  const iArr = limpo.indexOf("[");
  const fArr = limpo.lastIndexOf("]");
  if (iArr !== -1 && fArr > iArr)
    return JSON.parse(limpo.substring(iArr, fArr + 1));

  const iObj = limpo.indexOf("{");
  const fObj = limpo.lastIndexOf("}");
  if (iObj !== -1 && fObj > iObj)
    return JSON.parse(limpo.substring(iObj, fObj + 1));

  throw new Error("Gemini retornou JSON inválido.");
}

function prepararEventos(eventos) {
  return eventos.map((e) => ({
    id: e.id,
    summary: e.summary || "",
    status: e.status,
    colorId: e.colorId || null,
    colorHex: e.colorHex || null,
  }));
}

async function interpretarLote(eventos) {
  const prompt = `
Identifique os pacientes nos eventos da agenda médica abaixo, respeitando estritamente a cor do evento (colorHex ou colorId) informada.

MAPEAMENTO DE CORES DO GOOGLE CALENDAR (MUITO IMPORTANTE):
- Cor "11" / Hex #d50000 (Tomate): A pessoa é paciente, mas o status deve ser "cancelled" ou "absent" (NÃO CONSIDERAR PRESENÇA).
- Cor "5" / Hex #f6bf26 (Banana): A pessoa é paciente, mas o status deve ser "unconfirmed" (NÃO CONSIDERAR PRESENÇA).
- Cor "10" / Hex #0b8043 (Manjericão): Defina isPatient: false.
- Cor "14" / Hex #33b679 ou #b3dc6c (Sálvia): NÃO É PACIENTE. Defina isPatient: false.
- Cor "1" / Hex #7986cb (Lavanda): É PACIENTE VÁLIDO. Defina isPatient: true e status "attended".
- Cor "4" / Hex #e67c73 (Flamingo): NÃO MAIS É PACIENTE. Defina isPatient: false.
- Cor "3" / Hex #8e24aa (Uva): NÃO É PACIENTE. Defina isPatient: false.
- Cor "8" / Hex #616161 (Grafite): NÃO MAIS É PACIENTE. Defina isPatient: false.
- Qualquer outra cor sem regra específica: Analise se é consulta de paciente da Monique.

REGRAS CRÍTICAS E OBRIGATÓRIAS:
1. TELEFONE É OBRIGATÓRIO: Se o evento NÃO contiver um número de telefone (celular), NÃO É UM PACIENTE VÁLIDO. Defina isPatient: false imediatamente.
2. Extraia o telefone apenas com números (remover traços, espaços, parênteses).
3. Se houver casais no mesmo evento (ex: "João e Maria"), crie DOIS objetos separados, ambos com o mesmo "id" do evento.

Responda SOMENTE em JSON, como um Array de objetos:
[
  {
    "id": "ID_DO_EVENTO_AQUI",
    "isPatient": true,
    "name": "Nome do Paciente",
    "phone": "apenas numeros ou null",
    "status": "attended|scheduled|cancelled|unconfirmed",
    "confidence": 0.95
  }
]

EVENTOS A PROCESSAR:
${JSON.stringify(prepararEventos(eventos))}
`;

  const response = await chamarGeminiComRetry(
    () =>
      ai.models.generateContent({
        model: config.geminiModel,
        contents: prompt,
        config: { responseMimeType: "application/json", temperature: 0 },
      }),
    "Interpretação do lote",
  );

  return extrairJSON(response.text);
}

// ============================================================================
// SISTEMA DE RECONEXÃO COM CONTROLE DE PROGRESSO (CHECKPOINT)
// ============================================================================
async function interpretarEventos(eventos) {
  if (!eventos || eventos.length === 0) return [];

  let resultados = [];
  let ultimoLoteProcessado = 0;

  if (fs.existsSync(ARQUIVO_PROGRESSO)) {
    try {
      const progressoSalvo = JSON.parse(
        fs.readFileSync(ARQUIVO_PROGRESSO, "utf8"),
      );
      resultados = progressoSalvo.resultados || [];
      ultimoLoteProcessado = progressoSalvo.ultimoLoteProcessado || 0;
      console.log(
        `♻️  Retomando processamento do checkpoint: Lote ${ultimoLoteProcessado + 1}`,
      );
    } catch (e) {
      console.log("⚠️ Arquivo de progresso corrompido, recomeçando...");
    }
  }

  const totalLotes = Math.ceil(eventos.length / TAMANHO_LOTE);
  let loteAtual = 1;

  for (let i = 0; i < eventos.length; i += TAMANHO_LOTE) {
    if (loteAtual <= ultimoLoteProcessado) {
      loteAtual++;
      continue;
    }

    const lote = eventos.slice(i, i + TAMANHO_LOTE);

    console.log(
      `  🔎 Lote ${loteAtual}/${totalLotes} (${lote.length} eventos)...`,
    );

    const interpretados = await interpretarLote(lote);
    resultados.push(...interpretados);

    fs.writeFileSync(
      ARQUIVO_PROGRESSO,
      JSON.stringify({ ultimoLoteProcessado: loteAtual, resultados }, null, 2),
      "utf8",
    );

    console.log(`  ✅ Lote ${loteAtual}/${totalLotes} concluído.\n`);
    loteAtual++;

    if (loteAtual <= totalLotes) {
      await esperar(DELAY_ENTRE_LOTES);
    }
  }

  if (fs.existsSync(ARQUIVO_PROGRESSO)) {
    fs.unlinkSync(ARQUIVO_PROGRESSO);
  }

  return resultados;
}

// ============================================================================
// FUNÇÕES AUXILIARES DE PRÉ-FILTRAGEM, NORMALIZAÇÃO E DISTÂNCIA
// ============================================================================
function normalizePhone(phone) {
  if (!phone) return null;
  return String(phone).replace(/\D/g, "");
}

function getFirstName(fullName) {
  if (!fullName) return "";
  return String(fullName).trim().split(" ")[0].toLowerCase();
}

function extrairSufixoTelefone(phone) {
  if (!phone) return "";
  const limpo = normalizePhone(phone);
  return limpo.slice(-8);
}

function calcularDistanciaLevenshtein(a, b) {
  if (!a || !b) return (a || b).length;
  const matrix = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost,
      );
    }
  }
  return matrix[a.length][b.length];
}

function ehPrimeiroNomeSemelhante(nome1, nome2) {
  if (nome1 === nome2) return true;

  // Normaliza terminações ortográficas comuns (ex: Benjamim / Benjamin)
  const norm1 = nome1.replace(/m$/, "n");
  const norm2 = nome2.replace(/m$/, "n");
  if (norm1 === norm2) return true;

  // Permite até 2 edições de diferença no primeiro nome
  const distancia = calcularDistanciaLevenshtein(nome1, nome2);
  return distancia <= 2;
}

function ehTelefoneSemelhante(phone1, phone2) {
  const suf1 = extrairSufixoTelefone(phone1);
  const suf2 = extrairSufixoTelefone(phone2);

  if (!suf1 || !suf2 || suf1.length < 8 || suf2.length < 8) return false;

  if (suf1 === suf2) return true;

  // Tolera erro de digitação de 1 dígito nos 8 números finais
  const distancia = calcularDistanciaLevenshtein(suf1, suf2);
  return distancia <= 1;
}

// ============================================================================
// FUNÇÃO DE COMPARAÇÃO DE PACIENTE (RECONCILIAÇÃO)
// ============================================================================
async function compararPaciente(registro, candidatos) {
  if (!candidatos || candidatos.length === 0) {
    return {
      samePatient: false,
      patientId: null,
      confidence: 1.0,
      reason: "Nenhum candidato na lista.",
    };
  }

  const obsFirstName = getFirstName(registro.name);
  const obsPhone = normalizePhone(registro.phone);

  if (!obsPhone) {
    return {
      samePatient: false,
      patientId: null,
      confidence: 1.0,
      reason: "Descartado: Registro não possui número de celular.",
    };
  }

  const candidatosFiltrados = [];

  for (const cand of candidatos) {
    const candFirstName = getFirstName(cand.name);
    const candPhone = normalizePhone(cand.phone);

    // 1. Aprovação imediata se os últimos 8 dígitos forem idênticos (ex: 557388656730 == 88656730)
    if (
      candPhone &&
      extrairSufixoTelefone(obsPhone) === extrairSufixoTelefone(candPhone)
    ) {
      return {
        samePatient: true,
        patientId: cand.id,
        confidence: 0.99,
        reason:
          "Aprovação automática: O sufixo de 8 dígitos do celular coincide (considerando 55/DDD/9º dígito).",
      };
    }

    // 2. Pré-filtro para o Gemini: Encaminha se o primeiro nome OU o telefone forem semelhantes
    const nomeSemelhante = ehPrimeiroNomeSemelhante(
      obsFirstName,
      candFirstName,
    );
    const telSemelhante =
      candPhone && ehTelefoneSemelhante(obsPhone, candPhone);

    if (nomeSemelhante || telSemelhante) {
      candidatosFiltrados.push(cand);
    }
  }

  if (candidatosFiltrados.length === 0) {
    return {
      samePatient: false,
      patientId: null,
      confidence: 0.99,
      reason:
        "Rejeição automática via sistema: Sem equivalência de telefone nem de primeiro nome.",
    };
  }

  const prompt = `
Você é um especialista em reconciliação de dados de pacientes.
Analise o "REGISTRO" e verifique se pertence a algum dos "CANDIDATOS".

REGRAS CRÍTICAS DE DECISÃO:
1. NOMES PRATICAMENTE IDÊNTICOS: Se o nome completo for o mesmo ou tiver variações mínimas de ortografia (ex: "Benjamim Lucca Barbosa Vasconcelos" vs "Benjamin Lucca Barbosa Vasconcelos"), CONSIDERE QUE É A MESMA PESSOA (samePatient: true), mesmo que o número de telefone tenha 1 ou 2 dígitos errados.
2. FORMATOS DE TELEFONE: "557388656730", "73988656730" e "88656730" referem-se ao MESMO NÚMERO. Ignore prefixos de país (55), DDD (73) ou a ausência do nono dígito (9).
3. ERROS DE DIGITAÇÃO: Aceite divergências leves no telefone se o nome bater, ou divergências leves no nome se o telefone bater.
4. PESSOAS DIFERENTES: Se os nomes forem nitidamente de pessoas diferentes (ex: "Carlos Silva" vs "Maria Silva"), retorne samePatient: false.

REGISTRO OBSERVADO:
${JSON.stringify(registro)}

CANDIDATOS FILTRADOS:
${JSON.stringify(candidatosFiltrados)}

Responda SOMENTE em JSON no seguinte formato:
{ "samePatient": true, "patientId": "ID_DO_CANDIDATO", "confidence": 0.95, "reason": "Explicação detalhada da aprovação" }
ou 
{ "samePatient": false, "patientId": null, "confidence": 0.95, "reason": "Explicação detalhada da rejeição" }
`;

  const response = await chamarGeminiComRetry(
    () =>
      ai.models.generateContent({
        model: config.geminiModel,
        contents: prompt,
        config: { responseMimeType: "application/json", temperature: 0 },
      }),
    "Comparação de paciente",
  );

  return extrairJSON(response.text);
}

module.exports = {
  interpretarEventos,
  compararPaciente,
};
