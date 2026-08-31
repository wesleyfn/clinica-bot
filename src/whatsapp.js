const fs = require("fs");
const path = require("path");

const {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
} = require("@whiskeysockets/baileys");

const qrcode = require("qrcode");
const pino = require("pino");

const DIRETORIO_AUTH = path.join(process.cwd(), "auth_info_baileys");

let socketAtual = null;
let conexaoEmAndamento = null;

// ============================================================
// INICIAR / REUTILIZAR CONEXÃO
// ============================================================

async function iniciarConexao() {
  /*
   * Já existe uma conexão aberta.
   */
  if (socketAtual) {
    return socketAtual;
  }

  /*
   * Já existe uma tentativa de conexão.
   *
   * Evita criar dois sockets simultaneamente.
   */
  if (conexaoEmAndamento) {
    return conexaoEmAndamento;
  }

  conexaoEmAndamento = criarConexao();

  try {
    socketAtual = await conexaoEmAndamento;

    return socketAtual;
  } finally {
    conexaoEmAndamento = null;
  }
}

// ============================================================
// CRIAR SOCKET
// ============================================================

async function criarConexao() {
  const { state, saveCreds } = await useMultiFileAuthState(DIRETORIO_AUTH);

  const sock = makeWASocket({
    auth: state,

    logger: pino({
      level: "fatal",
    }),

    markOnlineOnConnect: false,
  });

  /*
   * IMPORTANTE:
   *
   * O WhatsApp pode atualizar as credenciais durante
   * o primeiro pareamento e durante a reconexão.
   */
  sock.ev.on("creds.update", saveCreds);

  return new Promise((resolve, reject) => {
    let resolvido = false;

    sock.ev.on("connection.update", async (update) => {
      const { connection, qr, lastDisconnect } = update;

      // ====================================================
      // QR CODE
      // ====================================================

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
              console.error("❌ Erro ao gerar QR Code:", erro);

              return;
            }

            console.log(output);
          },
        );
      }

      // ====================================================
      // CONEXÃO ABERTA
      // ====================================================

      if (connection === "open") {
        console.log("✅ WhatsApp conectado.");

        if (!resolvido) {
          resolvido = true;
          resolve(sock);
        }

        return;
      }

      // ====================================================
      // CONEXÃO FECHADA
      // ====================================================

      if (connection !== "close") {
        return;
      }

      const codigo = lastDisconnect?.error?.output?.statusCode;

      console.log(`⚠️ WhatsApp desconectado. Código: ${codigo}`);

      // ====================================================
      // 515 = RESTART REQUIRED
      // ====================================================

      if (codigo === DisconnectReason.restartRequired) {
        console.log("🔄 WhatsApp solicitou reinicialização da conexão.");

        console.log(
          "🔄 Reconectando automaticamente com as credenciais salvas...",
        );

        /*
         * O 515 acontece normalmente depois do
         * primeiro pareamento.
         *
         * NÃO é logout.
         *
         * NÃO devemos apagar auth_info_baileys.
         *
         * Criamos um novo socket usando as credenciais
         * que acabaram de ser salvas.
         */

        socketAtual = null;

        try {
          const novoSocket = await criarConexao();

          if (!resolvido) {
            resolvido = true;
            resolve(novoSocket);
          }

          return;
        } catch (erro) {
          if (!resolvido) {
            resolvido = true;
            reject(erro);
          }

          return;
        }
      }

      // ====================================================
      // LOGOUT REAL
      // ====================================================

      if (codigo === DisconnectReason.loggedOut) {
        socketAtual = null;

        console.error("❌ WhatsApp deslogou esta sessão.");

        console.error(
          "⚠️ Será necessário apagar auth_info_baileys e escanear um novo QR Code.",
        );

        if (!resolvido) {
          resolvido = true;

          reject(new Error("WhatsApp desconectado por logout."));
        }

        return;
      }

      // ====================================================
      // OUTRAS DESCONEXÕES
      // ====================================================

      socketAtual = null;

      /*
       * Para erros temporários, tentamos reconectar.
       *
       * Não fazemos isso imediatamente de forma recursiva
       * sem limite, para evitar loop infinito.
       */

      const reconectar = [
        DisconnectReason.connectionClosed,
        DisconnectReason.connectionLost,
        DisconnectReason.timedOut,
        DisconnectReason.connectionReplaced,
        DisconnectReason.unavailableService,
      ].includes(codigo);

      if (reconectar) {
        console.log(
          "🔄 Desconexão temporária. Tentando reconectar em 3 segundos...",
        );

        await new Promise((resolve) => setTimeout(resolve, 3000));

        try {
          const novoSocket = await criarConexao();

          if (!resolvido) {
            resolvido = true;
            resolve(novoSocket);
          }

          return;
        } catch (erro) {
          if (!resolvido) {
            resolvido = true;
            reject(erro);
          }

          return;
        }
      }

      // ====================================================
      // ERRO NÃO TRATADO
      // ====================================================

      if (!resolvido) {
        resolvido = true;

        reject(new Error(`WhatsApp desconectado. Código: ${codigo}`));
      }
    });
  });
}

// ============================================================
// ENVIAR MENSAGEM
// ============================================================

async function enviarMensagemWhatsApp(numeroDestino, texto) {
  try {
    const numero = String(numeroDestino || "").replace(/\D/g, "");

    if (!numero) {
      throw new Error("Número de destino inválido.");
    }

    if (!texto) {
      throw new Error("Texto da mensagem está vazio.");
    }

    console.log(`📱 Verificando WhatsApp: ${numero}`);

    const sock = await iniciarConexao();

    /*
     * Verifica se o número existe no WhatsApp.
     */
    const contatos = await sock.onWhatsApp(numero);

    const contato = contatos?.[0];

    if (!contato?.exists) {
      console.log(`❌ ${numero} não possui WhatsApp.`);

      return false;
    }

    const jid = contato.jid || `${numero}@s.whatsapp.net`;

    console.log(`📤 Enviando mensagem para ${jid}...`);

    await sock.sendMessage(jid, {
      text: texto,
    });

    console.log("🚀 Relatório enviado com sucesso.");

    return true;
  } catch (erro) {
    console.error("❌ Erro no WhatsApp:", erro.message);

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
