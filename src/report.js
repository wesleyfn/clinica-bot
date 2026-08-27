const { config } = require("./config");

const { carregarBanco, salvarBanco } = require("./store");

const { pacientesParaLembrar, registrarRecalls } = require("./recalls");

function criarRelatorio(pacientes) {
  const hoje = new Date().toLocaleDateString("pt-BR");

  let mensagem =
    `🤖 *Pacientes para lembrar*\n` +
    `📅 ${hoje}\n` +
    `⏳ ${config.monthsWithoutVisit} meses ou mais sem visita\n\n`;

  if (pacientes.length === 0) {
    return mensagem + "✅ Nenhum paciente precisa ser lembrado hoje.";
  }

  mensagem += `📋 *${pacientes.length} paciente(s)*\n\n`;

  pacientes.forEach((item, index) => {
    const data = new Date(`${item.visit.date}T12:00:00`).toLocaleDateString(
      "pt-BR",
    );

    mensagem += `*${index + 1}. 👤 ${item.patient.name}*\n`;
    mensagem += `📅 Última visita: ${data}\n`;
    mensagem += `📱 ${item.patient.phone || "Não encontrado"}\n\n`;
  });

  mensagem += "📌 Ação: lembrar cada paciente uma única vez.";

  return mensagem;
}

async function enviarRelatorio() {
  const db = carregarBanco();
  const pacientes = pacientesParaLembrar(db);
  const mensagem = criarRelatorio(pacientes);

  console.log("\n" + mensagem + "\n");

  /*
   * Se não tiver telefone da secretária,
   * apenas mostra o relatório.
   */

  if (!config.secretaryPhone) {
    console.log("⚠️ TELEFONE_SECRETARIA não configurado.");
    console.log("Nenhum recall foi registrado.");

    return;
  }

  const { enviarMensagemWhatsApp } = require("./whatsapp");
  const sucesso = await enviarMensagemWhatsApp(config.secretaryPhone, mensagem);

  /*
   * MUITO IMPORTANTE:
   *
   * Só marcamos os pacientes como lembrados
   * DEPOIS que o WhatsApp confirmou o envio.
   */

  if (!sucesso) {
    throw new Error(
      "O WhatsApp não confirmou o envio. " +
        "Nenhum paciente foi marcado como lembrado.",
    );
  }

  registrarRecalls(db, pacientes);
  salvarBanco(db);

  console.log(`✅ ${pacientes.length} recall(s) registrado(s).`);
}

module.exports = {
  criarRelatorio,
  enviarRelatorio,
};
