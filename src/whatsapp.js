
const path = require("path");

const qrcode = require("qrcode");
const pino = require("pino");

const DIRETORIO_AUTH = path.join(
  process.cwd(),
  "auth_info_baileys",
);

let socketAtual = null;
let conexaoEmAndamento = null;
let moduloBaileys = null;

// ============================================================
// CARREGAR BAILEYS (ESM)
// ============================================================

async function carregarBaileys() {
  if (!moduloBaileys) {
    moduloBaileys = await import("@whiskeysockets/baileys");
  }

  return moduloBaileys;
}

// ============================================================
// INICIAR / REUTILIZAR CONEXÃO
// ============================================================

async function iniciarConexao() {
  if (socketAtual?.status === "open") {
    return socketAtual;
  }

  if (conexaoEmAndamento) {
    return conexaoEmAndamento;
  }

  conexaoEmAndamento = (async () => {
    try {
      const { DisconnectReason } = await carregarBaileys();

      let sock = socketAtual;

      // Cria um novo socket somente quando necessário.
      if (
        !sock ||
        sock.status === "destroyed" ||
        sock.status === "closed"
      ) {
        sock = await criarConexao(DisconnectReason);
      }

      // O Baileys 7 controla a reconexão internamente.
      await sock.connect();

      return sock;
    } catch (erro) {
      console.error(
        "❌ Erro ao conectar ao WhatsApp:",
        erro.message,
      );

      if (
        socketAtual &&
        ["closed", "destroyed"].includes(socketAtual.status)
      ) {
        socketAtual = null;
      }

      throw erro;
    }
  })();

  try {
    return await conexaoEmAndamento;
  } finally {
    conexaoEmAndamento = null;
  }
}

// ============================================================
// CRIAR SOCKET
// ============================================================

async function criarConexao(DisconnectReason) {
  const {
    default: makeWASocket,
    useMultiFileAuthState,
  } = await carregarBaileys();

  const { state, saveCreds } = await useMultiFileAuthState(
    DIRETORIO_AUTH,
  );

  const sock = makeWASocket({
    auth: state,

    logger: pino({
      level: "fatal",
    }),

    markOnlineOnConnect: false,

    /*
     * Permite que o Baileys gerencie a reconexão.
     *
     * Inclui tratamento automático do código 515,
     * quedas de conexão e tentativas progressivas.
     */
    autoConnect: false,
  });

  socketAtual = sock;

  // ==========================================================
  // SALVAR CREDENCIAIS
  // ==========================================================

  sock.ev.on("creds.update", saveCreds);

  // ==========================================================
  // ATUALIZAÇÕES DA CONEXÃO
  // ==========================================================

  sock.ev.on("connection.update", async (update) => {
    const {
      connection,
      qr,
      lastDisconnect,
    } = update;

    // --------------------------------------------------------
    // QR CODE
    // --------------------------------------------------------

    if (qr) {
      console.log(
        "\n📱 Escaneie o QR Code com o WhatsApp:\n",
      );

      qrcode.toString(
        qr,
        {
          type: "terminal",
          small: true,
        },
        (erro, output) => {
          if (erro) {
            console.error(
              "❌ Erro ao gerar QR Code:",
              erro,
            );

            return;
          }

          console.log(output);
        },
      );
    }

    // --------------------------------------------------------
    // CONEXÃO ABERTA
    // --------------------------------------------------------

    if (connection === "open") {
      console.log("✅ WhatsApp conectado.");

      return;
    }

    // --------------------------------------------------------
    // CONEXÃO FECHADA
    // --------------------------------------------------------

    if (connection !== "close") {
      return;
    }

    const codigo =
      lastDisconnect?.error?.output?.statusCode;

    console.log(
      `⚠️ WhatsApp desconectado. Código: ${codigo}`,
    );

    // --------------------------------------------------------
    // LOGOUT / CONEXÃO SUBSTITUÍDA
    // --------------------------------------------------------

    const encerramentosDefinitivos = [
      DisconnectReason.loggedOut,
      DisconnectReason.forbidden,
      DisconnectReason.multideviceMismatch,
      DisconnectReason.connectionReplaced,
    ];

    if (encerramentosDefinitivos.includes(codigo)) {
      socketAtual = null;

      console.error(
        "❌ A sessão do WhatsApp não pode ser reconectada automaticamente.",
      );

      if (codigo === DisconnectReason.loggedOut) {
        console.error(
          "⚠️ Logout detectado. Será necessário parear novamente.",
        );

        console.error(
          "⚠️ Apague auth_info_baileys somente se for realizar um novo pareamento.",
        );
      }

      if (codigo === DisconnectReason.connectionReplaced) {
        console.error(
          "⚠️ Esta sessão foi substituída por outra conexão.",
        );
      }

      return;
    }

    // --------------------------------------------------------
    // RECONEXÃO AUTOMÁTICA
    // --------------------------------------------------------

    /*
     * Não criamos outro socket aqui.
     *
     * Com autoConnect: false, o Baileys 7 possui
     * uma política própria de reconexão.
     *
     * O código 515 também é tratado internamente.
     */

    console.log(
      "🔄 O Baileys gerenciará a reconexão automaticamente.",
    );
  });

  return sock;
}

// ============================================================
// ENVIAR MENSAGEM
// ============================================================

async function enviarMensagemWhatsApp(
  numeroDestino,
  texto,
) {
  try {
    const numero = String(
      numeroDestino || "",
    ).replace(/\D/g, "");

    if (!numero) {
      throw new Error(
        "Número de destino inválido.",
      );
    }

    if (
      typeof texto !== "string" ||
      !texto.trim()
    ) {
      throw new Error(
        "Texto da mensagem está vazio.",
      );
    }

    console.log(
      `📱 Verificando WhatsApp: ${numero}`,
    );

    const sock = await iniciarConexao();

    // --------------------------------------------------------
    // VERIFICAR SE O NÚMERO POSSUI WHATSAPP
    // --------------------------------------------------------

    const jidConsulta = `${numero}@s.whatsapp.net`;

    const contatos = await sock.onWhatsApp(
      jidConsulta,
    );

    const contato = contatos?.[0];

    if (!contato?.exists || !contato?.jid) {
      console.log(
        `❌ ${numero} não possui WhatsApp.`,
      );

      return false;
    }

    /*
     * Utilize o JID retornado pelo WhatsApp.
     * Na versão 7, os identificadores PN e LID
     * possuem tratamento específico.
     */

    const jid = contato.jid;

    // --------------------------------------------------------
    // ENVIAR MENSAGEM
    // --------------------------------------------------------

    console.log(
      `📤 Enviando mensagem para ${jid}...`,
    );

    await sock.sendMessage(jid, {
      text: texto,
    });

    console.log(
      "🚀 Mensagem enviada com sucesso.",
    );

    return true;

  } catch (erro) {
    console.error(
      "❌ Erro no WhatsApp:",
      erro.message,
    );

    return false;
  }
}

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
  iniciarConexao,
  enviarMensagemWhatsApp,
};
