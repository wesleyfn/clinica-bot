const {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
} = require("@whiskeysockets/baileys");

const qrcode = require("qrcode");

const pino = require("pino");

async function iniciarConexao() {
  const { state, saveCreds } = await useMultiFileAuthState("auth_info_baileys");

  const sock = makeWASocket({
    auth: state,

    logger: pino({
      level: "fatal",
    }),
  });

  sock.ev.on("creds.update", saveCreds);

  return new Promise((resolve, reject) => {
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

        resolve(sock);
      }

      if (connection === "close") {
        const codigo = lastDisconnect?.error?.output?.statusCode;

        const reconectar = codigo !== DisconnectReason.loggedOut;

        if (reconectar) {
          try {
            const novo = await iniciarConexao();

            resolve(novo);
          } catch (erro) {
            reject(erro);
          }
        } else {
          reject(new Error("WhatsApp desconectado por logout."));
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

    await new Promise((resolve) => setTimeout(resolve, 2000));

    return true;
  } catch (erro) {
    console.error("❌ Erro no WhatsApp:", erro.message);

    return false;
  }
}

module.exports = {
  iniciarConexao,
  enviarMensagemWhatsApp,
};
