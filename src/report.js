const { config } = require("./config");

const {
  carregarBanco,
  salvarBanco,
} = require("./store");

const {
  pacientesParaLembrar,
  registrarRecalls,
} = require("./recalls");

/**
 * Formata uma data YYYY-MM-DD para DD/MM/YYYY.
 */
function formatarData(data) {
  if (!data) {
    return "Não encontrada";
  }

  /*
   * Usamos meio-dia para evitar problemas de timezone
   * ao converter uma data do Google Calendar.
   */
  const valor = new Date(`${data}T12:00:00`);

  if (Number.isNaN(valor.getTime())) {
    return "Data inválida";
  }

  return valor.toLocaleDateString("pt-BR");
}

/**
 * Formata o telefone para o relatório.
 *
 * Mantemos somente números porque é o formato usado
 * pelo Baileys.
 */
function formatarTelefone(telefone) {
  if (!telefone) {
    return "Não encontrado";
  }

  return String(telefone).replace(/\D/g, "");
}

/**
 * Remove nomes duplicados e monta:
 *
 * João
 *
 * ou:
 *
 * João e Maria
 *
 * ou:
 *
 * João, Maria e Pedro
 */
function formatarNomes(pacientes) {
  const nomes = [];

  for (const paciente of pacientes) {
    if (!paciente.name) {
      continue;
    }

    const nome = String(
      paciente.name,
    ).trim();

    if (!nome) {
      continue;
    }

    const existe = nomes.some(
      (item) =>
        item.toLowerCase() ===
        nome.toLowerCase(),
    );

    if (!existe) {
      nomes.push(nome);
    }
  }

  if (nomes.length === 0) {
    return "Paciente não identificado";
  }

  if (nomes.length === 1) {
    return nomes[0];
  }

  if (nomes.length === 2) {
    return `${nomes[0]} e ${nomes[1]}`;
  }

  return (
    nomes.slice(0, -1).join(", ") +
    " e " +
    nomes[nomes.length - 1]
  );
}

/**
 * Cria o relatório que será enviado para a secretária.
 */
function criarRelatorio(grupos) {
  const hoje =
    new Date().toLocaleDateString(
      "pt-BR",
    );

  let mensagem =
    `🤖 *Pacientes para lembrar*\n` +
    `📅 ${hoje}\n` +
    `⏳ ${config.monthsWithoutVisit} meses ou mais sem visita\n\n`;

  if (!grupos || grupos.length === 0) {
    return (
      mensagem +
      "✅ Nenhum paciente precisa ser lembrado hoje."
    );
  }

  mensagem +=
    `📋 *${grupos.length} grupo(s) de WhatsApp*\n\n`;

  grupos.forEach((grupo, index) => {
    const nomes = formatarNomes(
      grupo.patients,
    );

    const telefone =
      formatarTelefone(
        grupo.phone,
      );

    const data =
      formatarData(
        grupo.visit?.date,
      );

    mensagem +=
      `*${index + 1}. 👤 ${nomes}*\n`;

    mensagem +=
      `📱 ${telefone}\n`;

    mensagem +=
      `📅 Última visita: ${data}\n\n`;
  });

  mensagem +=
    "📌 *Ação:* lembrar cada grupo de WhatsApp uma única vez.";

  return mensagem;
}

/**
 * Envia o relatório para a secretária.
 *
 * IMPORTANTE:
 *
 * Só registra os recalls depois que o Baileys
 * confirmar o envio.
 */
async function enviarRelatorio() {
  const db = carregarBanco();

  const grupos =
    pacientesParaLembrar(db);

  const mensagem =
    criarRelatorio(grupos);

  console.log(
    "\n==============================",
  );

  console.log(
    "📋 RELATÓRIO DE RECALL",
  );

  console.log(
    "==============================\n",
  );

  console.log(
    mensagem,
  );

  console.log(
    "\n==============================\n",
  );

  /*
   * Nenhum paciente para lembrar.
   *
   * Não precisamos conectar ao WhatsApp.
   */
  if (grupos.length === 0) {
    console.log(
      "ℹ️ Nenhum recall pendente.",
    );

    return;
  }

  /*
   * Sem telefone da secretária:
   * mostra no terminal, mas NÃO registra recall.
   */
  if (!config.secretaryPhone) {
    console.log(
      "⚠️ TELEFONE_SECRETARIA não configurado.",
    );

    console.log(
      "⚠️ Nenhum recall foi registrado.",
    );

    return;
  }

  console.log(
    "📱 Enviando relatório para a secretária...",
  );

  const {
    enviarMensagemWhatsApp,
  } = require("./whatsapp");

  const sucesso =
    await enviarMensagemWhatsApp(
      config.secretaryPhone,
      mensagem,
    );

  /*
   * O ponto mais importante do fluxo.
   *
   * Se o WhatsApp falhar:
   *
   * NÃO alteramos o banco.
   *
   * Portanto amanhã o mesmo grupo continuará
   * aparecendo.
   */
  if (!sucesso) {
    throw new Error(
      "O WhatsApp não confirmou o envio. " +
        "Nenhum paciente foi marcado como lembrado.",
    );
  }

  /*
   * WhatsApp confirmou.
   *
   * Agora podemos registrar os recalls.
   */
  registrarRecalls(
    db,
    grupos,
  );

  salvarBanco(db);

  console.log(
    `✅ ${grupos.length} grupo(s) registrado(s) como lembrado(s).`,
  );
}

module.exports = {
  criarRelatorio,
  enviarRelatorio,
  formatarNomes,
  formatarData,
  formatarTelefone,
};