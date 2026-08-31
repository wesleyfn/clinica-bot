const {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
} = require("@whiskeysockets/baileys");

const qrcode = require("qrcode");
const pino = require("pino");

let sockAtual = null;
let promessaConexao = null;

async function iniciarConexao() {
  /*
   * Já conectado.
   */
  if (sockAtual && sockAtual.user) {
    return sockAtual;
  }

  /*
   * Outra tentativa de conexão já está
   * acontecendo.
   */
  if (promessaConexao) {
    return promessaConexao;
  }

  promessaConexao = conectarWhatsApp();

  try {
    sockAtual = await promessaConexao;

    return sockAtual;
  } finally {
    promessaConexao = null;
  }
}

async function conectarWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState("auth_info_baileys");

  const sock = makeWASocket({
    auth: state,

    logger: pino({
      level: "fatal",
    }),
  });

  sock.ev.on("creds.update", saveCreds);

  return new Promise((resolve, reject) => {
    let resolvido = false;

    sock.ev.on("connection.update", async (update) => {
      const { connection, qr, lastDisconnect } = update;

      if (qr) {
        console.log("\n📱 Escaneie o QR Code com o WhatsApp:\n");

        qrcode.toString(
          qr,
          {
            type: "terminal",
            small: true,
          },
          (erro, output) => {
            if (erro) {
              console.error(erro);
            } else {
              console.log(output);
            }
          },
        );
      }

      if (connection === "open") {
        console.log("✅ WhatsApp conectado.");

        if (!resolvido) {
          resolvido = true;

          resolve(sock);
        }
      }

      if (connection === "close") {
        const codigo = lastDisconnect?.error?.output?.statusCode;

        /*
         * Logout definitivo.
         */
        if (codigo === DisconnectReason.loggedOut) {
          sockAtual = null;

          if (!resolvido) {
            resolvido = true;

            reject(new Error("WhatsApp desconectado por logout."));
          }

          return;
        }

        /*
         * Se caiu durante uma conexão
         * inicial, deixa a tentativa falhar.
         *
         * O systemd mantém o processo vivo.
         */
        sockAtual = null;

        if (!resolvido) {
          resolvido = true;

          reject(new Error(`WhatsApp desconectado. Código: ${codigo}`));
        }
      }
    });
  });
}

async function enviarMensagemWhatsApp(numeroDestino, texto) {
  try {
    const sock = await iniciarConexao();

    const numero = String(numeroDestino).replace(/\D/g, "");

    if (!numero) {
      throw new Error("Número de destino inválido.");
    }

    const jid = `${numero}@s.whatsapp.net`;

    console.log(`📱 Verificando WhatsApp: ${numero}`);

    const [contato] = await sock.onWhatsApp(jid);

    if (!contato?.exists) {
      console.log(`❌ ${numero} não possui WhatsApp.`);

      return false;
    }

    await sock.sendMessage(contato.jid, {
      text: texto,
    });

    console.log("🚀 Relatório enviado.");

    return true;
  } catch (erro) {
    console.error("❌ Erro no WhatsApp:", erro.message);

    sockAtual = null;

    return false;
  }
}

module.exports = {
  iniciarConexao,
  enviarMensagemWhatsApp,
};
