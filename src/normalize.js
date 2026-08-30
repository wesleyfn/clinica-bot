/**
 * Formata para salvar no banco bonitinho.
 * Ex: "wEsLeY fRaNcIsCo" -> "Wesley Francisco"
 */
function formatarNomeComoCadastrado(nome) {
  return String(nome || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .split(" ")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

/**
 * Limpa o nome para a IA e o código compararem sem erros.
 */
function normalizarNomeParaComparacao(nome) {
  return String(nome || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // Remove acentos
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizarTelefone(telefone) {
  let numero = String(telefone || "").replace(/\D/g, "");

  if (!numero) {
    return null;
  }

  // Adiciona o DDI para padronizar ao salvar no banco
  if (numero.length === 10 || numero.length === 11) {
    numero = `55${numero}`;
  }

  if (numero.startsWith("0055")) {
    numero = numero.substring(2);
  }

  return numero;
}

/**
 * Regras 1 e 2: Ignora DDI/DDD e compara apenas os últimos 8 dígitos
 */
function telefonesEquivalentes(a, b) {
  let numA = String(a || "").replace(/\D/g, "");
  let numB = String(b || "").replace(/\D/g, "");

  if (!numA || !numB) {
    return false;
  }

  // Compara somente os 8 últimos dígitos
  return numA.slice(-8) === numB.slice(-8);
}

module.exports = {
  formatarNomeComoCadastrado,
  normalizarNomeParaComparacao,
  normalizarTelefone,
  telefonesEquivalentes,
};