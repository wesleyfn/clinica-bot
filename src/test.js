const fs = require("fs");
const { google } = require("googleapis");
const { config } = require("./config");
const { interpretarEventos } = require("./ai");
const { resolverPaciente } = require("./patients");
const { pacientesParaLembrar } = require("./recalls");

// ============================================================================
// PARÂMETROS DO EVENTO REAL
// ============================================================================
const CALENDAR_ID = "moniquembdantas@gmail.com";
const EVENT_ID = "cgsm2c1h68p3ibb1c8smcb9k6kq3cbb2c8q64bb46cs34e1i74sjgdpjcc";
// ============================================================================

function obterCalendar() {
  if (!fs.existsSync(config.paths.googleCredentials)) {
    throw new Error(
      `Credencial do Google não encontrada:\n${config.paths.googleCredentials}`,
    );
  }

  const auth = new google.auth.GoogleAuth({
    keyFile: config.paths.googleCredentials,
    scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
  });

  return google.calendar({
    version: "v3",
    auth,
  });
}

function simplificarEvento(evento) {
  const inicio = evento.start?.dateTime || evento.start?.date || null;

  return {
    id: evento.id,
    summary: evento.summary || "",
    description: evento.description || "",
    date: inicio ? inicio.substring(0, 10) : null,
    start: inicio,
    status: evento.status || "confirmed",
    colorId: evento.colorId || null,
  };
}

async function testarEventoReal() {
  console.log("==================================================");
  console.log("📡 BUSCANDO EVENTO REAL NA API DO GOOGLE CALENDAR");
  console.log("==================================================\n");

  const calendar = obterCalendar();
  let eventoBruto;

  try {
    const response = await calendar.events.get({
      calendarId: CALENDAR_ID,
      eventId: EVENT_ID,
    });
    eventoBruto = response.data;
  } catch (erro) {
    console.error("❌ Erro ao buscar evento no Google Calendar:", erro.message);
    return;
  }

  const eventoSimplicado = simplificarEvento(eventoBruto);

  console.log("📌 *DADOS DO EVENTO RECUPERADO:*");
  console.log(`- ID:          ${eventoSimplicado.id}`);
  console.log(`- Título:      "${eventoSimplicado.summary}"`);
  console.log(
    `- Descrição:   "${eventoSimplicado.description || "(sem descrição)"}"`,
  );
  console.log(
    `- ColorId:     ${eventoSimplicado.colorId ? `"${eventoSimplicado.colorId}"` : "null (Cor padrão)"}`,
  );
  console.log(`- Data:        ${eventoSimplicado.date}`);
  console.log(`- Status:      ${eventoSimplicado.status}\n`);

  // 1. CHAMADA DA IA
  console.log("🤖 1. Enviando para a IA Gemini (ai.js)...");
  let interpretacoes = [];

  try {
    interpretacoes = await interpretarEventos([eventoSimplicado]);
  } catch (erro) {
    console.error("❌ ERRO NA CHAMADA DA IA:", erro.message);
    return;
  }

  console.log("\n📥 *RESPOSTA DA IA:*");
  console.log(JSON.stringify(interpretacoes, null, 2));

  const inter = interpretacoes[0];

  if (!inter) {
    console.log("\n❌ A IA não retornou nenhum objeto para este evento.");
    return;
  }

  // 2. DIAGNÓSTICO DA IA
  console.log("\n📊 *ANÁLISE DO RETORNO DA IA:*");
  console.log(
    `- É Paciente (isPatient)?  ${inter.isPatient ? "✅ SIM" : "❌ NÃO"}`,
  );
  console.log(`- Nome Extraído:           "${inter.name || "N/A"}"`);
  console.log(`- Telefone Extraído:       "${inter.phone || "N/A"}"`);
  console.log(`- Status Atribuído:        "${inter.status}"`);
  console.log(`- Grau de Confiança:       ${inter.confidence}`);

  if (!inter.isPatient) {
    console.log(
      "\n🚫 RESULTADO: A IA definiu 'isPatient: false'. O evento foi ignorado por regra de negócio.",
    );
    return;
  }

  if (!inter.phone) {
    console.log(
      "\n⚠️ RESULTADO: Sem telefone válido extraído. O evento será descartado.",
    );
    return;
  }

  // 3. RESOLUÇÃO DE PACIENTE (PATIENTS.JS)
  console.log(
    "\n👤 2. Testando cadastro/reconciliação do paciente (patients.js)...",
  );

  const dbMock = {
    patients: [],
    visits: [],
    recalls: [],
    reviews: [],
    events: [],
  };

  const resPaciente = await resolverPaciente(dbMock, inter, eventoSimplicado);

  if (resPaciente.review) {
    console.log("\n🔎 RESULTADO: Requer REVISÃO manual.");
    console.log(JSON.stringify(resPaciente.review, null, 2));
    return;
  }

  if (resPaciente.patient) {
    console.log(
      `✅ Paciente cadastrado/vinculado via método: [${resPaciente.method}]`,
    );
    console.log(`- ID:   ${resPaciente.patient.id}`);
    console.log(`- Nome: ${resPaciente.patient.name}`);
    console.log(`- Tel:  ${resPaciente.patient.phone}`);

    dbMock.visits.push({
      id: "visit_real_001",
      patientId: resPaciente.patient.id,
      date: eventoSimplicado.date,
      googleEventId: eventoSimplicado.id,
      originalTitle: eventoSimplicado.summary,
      colorId: eventoSimplicado.colorId,
      cancelled:
        eventoSimplicado.colorId === "11" || inter.status === "cancelled",
      createdAt: new Date().toISOString(),
    });
  }

  // 4. VERIFICAÇÃO DE RECALL (RECALLS.JS)
  console.log("\n📋 3. Verificando elegibilidade no recall (recalls.js)...");

  const listaRecalls = pacientesParaLembrar(dbMock);

  if (listaRecalls.length > 0) {
    console.log("\n🎉 ==================================================");
    console.log("✅ APROVADO! O paciente ENTRARÁ no relatório da secretária.");
    console.log("==================================================");
  } else {
    console.log("\n⛔ REJEITADO! O paciente NÃO entrará no relatório.");
    console.log("\nMotivos prováveis:");
    console.log("1. A cor do evento não é Lavanda ('1').");
    console.log("2. A data da consulta não completou 6 meses.");
    console.log("3. Evento cancelado ou ausente.");
  }
}

testarEventoReal();
