/**
 * Gerador Oficial de PIX Estático (Padrão Banco Central do Brasil / EMVCo BR Code)
 * + Renderizador QR Code leve e sem backend.
 */

(function (global) {
  'use strict';

  function crc16Ccitt(str) {
    let crc = 0xffff;
    const bytes = new TextEncoder().encode(str);
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i] << 8;
      for (let b = 0; b < 8; b++) {
        if (crc & 0x8000) {
          crc = ((crc << 1) ^ 0x1021) & 0xffff;
        } else {
          crc = (crc << 1) & 0xffff;
        }
      }
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  function stripAccents(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9 @._-]/g, '');
  }

  function tlv(tag, val) {
    const len = String(val.length).padStart(2, '0');
    return `${tag}${len}${val}`;
  }

  function gerarPixBrCode({ chavePix, nomeRecebedor, cidade, valor, txid = 'CORTEEMBU' }) {
    const chave = String(chavePix || '').trim();
    const nome = stripAccents(nomeRecebedor || 'EMBU FERRAGENS').trim().toUpperCase().slice(0, 25);
    const cid = stripAccents(cidade || 'EMBU DAS ARTES').trim().toUpperCase().slice(0, 15);
    const valStr = Number(valor || 0).toFixed(2);
    const tx = stripAccents(txid || 'CORTEEMBU').replace(/\s+/g, '').toUpperCase().slice(0, 25) || 'CORTEEMBU';

    const tag26 = tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', chave));

    const payloadSemCrc =
      tlv('00', '01') +
      tlv('01', '12') +
      tag26 +
      tlv('52', '0000') +
      tlv('53', '986') +
      (Number(valor) > 0 ? tlv('54', valStr) : '') +
      tlv('58', 'BR') +
      tlv('59', nome) +
      tlv('60', cid) +
      tlv('62', tlv('05', tx)) +
      '6304';

    return payloadSemCrc + crc16Ccitt(payloadSemCrc);
  }

  /**
   * Renderiza QR Code no elemento alvo usando QRCodeJS (se carregado) ou fallback de imagem QR API.
   */
  function renderPixQr(containerEl, payloadPix) {
    if (!containerEl) return;
    containerEl.innerHTML = '';

    if (typeof global.QRCode === 'function') {
      new global.QRCode(containerEl, {
        text: payloadPix,
        width: 196,
        height: 196,
        colorDark: '#0f172a',
        colorLight: '#ffffff',
        correctLevel: global.QRCode.CorrectLevel.M,
      });
    } else {
      const img = document.createElement('img');
      img.alt = 'QR Code PIX';
      img.width = 196;
      img.height = 196;
      img.style.borderRadius = '8px';
      img.src = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(payloadPix)}`;
      containerEl.appendChild(img);
    }
  }

  global.EmbuPix = {
    crc16Ccitt,
    gerarPixBrCode,
    renderPixQr,
  };
})(typeof window !== 'undefined' ? window : globalThis);
