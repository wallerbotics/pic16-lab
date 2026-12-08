// Ensamblador MPASM (subconjunto) para el núcleo medio PIC16 (PIC16F84A).
// Convierte el texto en palabras de 14 bits y guarda la relación línea ↔ dirección.

export const PREDEFINED = {
  INDF: 0x00, TMR0: 0x01, PCL: 0x02, STATUS: 0x03, FSR: 0x04, PORTA: 0x05, PORTB: 0x06,
  EEDATA: 0x08, EEADR: 0x09, PCLATH: 0x0A, INTCON: 0x0B,
  OPTION_REG: 0x81, TRISA: 0x85, TRISB: 0x86, EECON1: 0x88, EECON2: 0x89,
  // Bits de STATUS
  C: 0, DC: 1, Z: 2, NOT_PD: 3, NOT_TO: 4, RP0: 5, RP1: 6, IRP: 7,
  // Destino
  W: 0, F: 1,
};

const BYTE_OPS = { // opcode de 6 bits (bits 13..8 sin d) — formato 00 oooo dfff ffff
  ADDWF: 0b000111, ANDWF: 0b000101, COMF: 0b001001, DECF: 0b000011, DECFSZ: 0b001011,
  INCF: 0b001010, INCFSZ: 0b001111, IORWF: 0b000100, MOVF: 0b001000, RLF: 0b001101,
  RRF: 0b001100, SUBWF: 0b000010, SWAPF: 0b001110, XORWF: 0b000110,
};
const BIT_OPS = { BCF: 0b0100, BSF: 0b0101, BTFSC: 0b0110, BTFSS: 0b0111 };
const LIT_OPS = { ADDLW: 0x3E00, ANDLW: 0x3900, IORLW: 0x3800, MOVLW: 0x3000, RETLW: 0x3400, SUBLW: 0x3C00, XORLW: 0x3A00 };
const NO_ARG = { NOP: 0x0000, RETURN: 0x0008, RETFIE: 0x0009, CLRWDT: 0x0064, SLEEP: 0x0063, CLRW: 0x0100 };
export const MNEMONICS = new Set([...Object.keys(BYTE_OPS), ...Object.keys(BIT_OPS), ...Object.keys(LIT_OPS), ...Object.keys(NO_ARG), 'CLRF', 'MOVWF', 'GOTO', 'CALL']);
const DIRECTIVES = new Set(['EQU', 'ORG', 'END', 'LIST', 'INCLUDE', '#INCLUDE', '__CONFIG', 'RADIX', 'CBLOCK', 'ENDC', 'PROCESSOR', 'ERRORLEVEL', '#DEFINE']);

export const PROGRAM_SIZE = 1024; // PIC16F84A: 1K palabras
const ERASED = 0x3FFF; // memoria sin programar = ADDLW 0xFF

function parseNumber(tok, radix = 16) {
  const t = tok.trim();
  let m;
  if ((m = /^\.(\d+)$/.exec(t))) return parseInt(m[1], 10);
  if ((m = /^[dD]'(\d+)'$/.exec(t))) return parseInt(m[1], 10);
  if ((m = /^[hH]'([0-9a-fA-F]+)'$/.exec(t))) return parseInt(m[1], 16);
  if ((m = /^[bB]'([01]+)'$/.exec(t))) return parseInt(m[1], 2);
  if ((m = /^[oO]'([0-7]+)'$/.exec(t))) return parseInt(m[1], 8);
  if ((m = /^0[xX]([0-9a-fA-F]+)$/.exec(t))) return parseInt(m[1], 16);
  if ((m = /^([0-9][0-9a-fA-F]*)[hH]$/.exec(t))) return parseInt(m[1], 16);
  if ((m = /^([01]+)[bB]$/.exec(t))) return parseInt(m[1], 2);
  if ((m = /^\d[0-9a-fA-F]*$/.exec(t))) return parseInt(t, radix);
  return null;
}

/** Divide una línea en etiqueta, mnemónico, operandos y comentario. */
export function splitLine(raw) {
  let code = raw;
  let comment = '';
  const sc = raw.indexOf(';');
  if (sc >= 0) { code = raw.slice(0, sc); comment = raw.slice(sc); }
  const startsAtCol0 = /^[^\s]/.test(code);
  const toks = code.trim().length ? code.trim().split(/\s+/) : [];
  let label = null;
  if (toks.length && (startsAtCol0 || /:$/.test(toks[0])) && !MNEMONICS.has(toks[0].replace(/:$/, '').toUpperCase())
      && !DIRECTIVES.has(toks[0].toUpperCase())) {
    label = toks.shift().replace(/:$/, '');
  }
  // Caso "ETIQUETA EQU valor" con la etiqueta indentada
  if (!label && toks.length >= 2 && toks[1].toUpperCase() === 'EQU') label = toks.shift();
  const op = toks.length ? toks.shift() : null;
  const args = toks.join(' ').split(',').map((s) => s.trim()).filter((s) => s.length);
  return { label, op, args, comment };
}

export function assemble(source) {
  const lines = source.replace(/\r/g, '').split('\n');
  const symbols = { ...PREDEFINED };
  const userSymbols = {};          // EQU del usuario (para la vista de variables)
  const labels = {};               // etiquetas de código
  const errors = [];
  const warnings = [];
  const parsed = [];
  const radix = 16;

  // Pasada 1: direcciones y símbolos
  let pc = 0;
  let ended = false;
  lines.forEach((raw, i) => {
    if (ended) { parsed.push({ line: i, raw, skip: true }); return; }
    const p = splitLine(raw);
    p.line = i; p.raw = raw;
    const OP = p.op ? p.op.toUpperCase() : null;
    if (OP === 'EQU') {
      if (!p.label) errors.push({ line: i, msg: 'EQU sin nombre', key: 'errEquName' });
      else {
        const v = evalExpr(p.args.join(','), symbols, radix);
        if (v === null) errors.push({ line: i, msg: `Valor inválido en EQU: ${p.args.join(',')}`, key: 'errEquValue', arg: p.args.join(',') });
        else { symbols[p.label] = v; symbols[p.label.toUpperCase()] = v; userSymbols[p.label] = v; }
      }
      p.kind = 'equ'; parsed.push(p); return;
    }
    if (p.label) {
      if (labels[p.label] !== undefined) errors.push({ line: i, msg: `Etiqueta repetida: ${p.label}`, key: 'errDupLabel', arg: p.label });
      labels[p.label] = pc;
    }
    if (!OP) { p.kind = 'blank'; parsed.push(p); return; }
    if (OP === 'ORG') {
      const v = evalExpr(p.args[0] || '', symbols, radix);
      if (v === null) errors.push({ line: i, msg: 'ORG inválido', key: 'errOrg' });
      else { pc = v; if (p.label) labels[p.label] = pc; }
      p.kind = 'org'; parsed.push(p); return;
    }
    if (OP === 'END') { p.kind = 'end'; ended = true; parsed.push(p); return; }
    if (DIRECTIVES.has(OP)) { p.kind = 'directive'; parsed.push(p); return; }
    if (!MNEMONICS.has(OP)) { errors.push({ line: i, msg: `Instrucción desconocida: ${p.op}`, key: 'errUnknownOp', arg: p.op }); p.kind = 'bad'; parsed.push(p); return; }
    p.kind = 'instr'; p.addr = pc; pc += 1; parsed.push(p);
  });
  if (!ended) warnings.push({ line: lines.length - 1, msg: 'Falta la directiva END', key: 'warnNoEnd' });

  // Pasada 2: codificación
  const all = { ...symbols, ...labels };
  Object.keys(labels).forEach((k) => { all[k.toUpperCase()] = all[k.toUpperCase()] ?? labels[k]; });
  const memory = new Uint16Array(PROGRAM_SIZE).fill(ERASED);
  const used = new Uint8Array(PROGRAM_SIZE);
  const addrToLine = new Int32Array(PROGRAM_SIZE).fill(-1);
  const lineToAddr = {};
  for (const p of parsed) {
    if (p.kind !== 'instr') continue;
    const OP = p.op.toUpperCase();
    const err = (key, msg, arg) => errors.push({ line: p.line, msg, key, arg });
    const val = (tok, what) => {
      if (tok === undefined || tok === '') { err('errMissingArg', `Falta ${what}`, what); return 0; }
      const v = evalExpr(tok, all, radix);
      if (v === null) { err('errUndefined', `Símbolo no definido: ${tok}`, tok); return 0; }
      return v;
    };
    const dest = (tok) => {
      if (tok === undefined) { warnings.push({ line: p.line, msg: 'Destino omitido: se asume F', key: 'warnDest' }); return 1; }
      const v = val(tok, 'destino');
      return v ? 1 : 0;
    };
    let word = 0;
    if (BYTE_OPS[OP] !== undefined) {
      const f = val(p.args[0], 'registro') & 0x7F;
      word = (BYTE_OPS[OP] << 8) | (dest(p.args[1]) << 7) | f;
    } else if (BIT_OPS[OP] !== undefined) {
      const f = val(p.args[0], 'registro') & 0x7F;
      const b = val(p.args[1], 'bit');
      if (b > 7) err('errBit', `Bit fuera de rango (0-7): ${p.args[1]}`, p.args[1]);
      word = (BIT_OPS[OP] << 10) | ((b & 7) << 7) | f;
    } else if (LIT_OPS[OP] !== undefined) {
      const k = val(p.args[0], 'literal');
      if (k > 0xFF || k < -128) warnings.push({ line: p.line, msg: `Literal truncado a 8 bits: ${p.args[0]}`, key: 'warnTrunc', arg: p.args[0] });
      word = LIT_OPS[OP] | (k & 0xFF);
    } else if (NO_ARG[OP] !== undefined) {
      word = NO_ARG[OP];
    } else if (OP === 'CLRF') {
      word = 0x0180 | (val(p.args[0], 'registro') & 0x7F);
    } else if (OP === 'MOVWF') {
      word = 0x0080 | (val(p.args[0], 'registro') & 0x7F);
    } else if (OP === 'GOTO' || OP === 'CALL') {
      const k = val(p.args[0], 'destino');
      word = (OP === 'GOTO' ? 0x2800 : 0x2000) | (k & 0x7FF);
    }
    if (p.addr >= PROGRAM_SIZE) { err('errTooBig', 'El programa no entra en 1K palabras'); continue; }
    if (used[p.addr]) err('errOverlap', `Dos instrucciones en la misma dirección 0x${p.addr.toString(16)}`);
    memory[p.addr] = word; used[p.addr] = 1; addrToLine[p.addr] = p.line; lineToAddr[p.line] = p.addr; p.word = word;
  }
  return { memory, used, addrToLine, lineToAddr, labels, symbols: userSymbols, errors, warnings, parsed, size: used.reduce((a, b) => a + b, 0) };
}

function evalExpr(expr, symbols, radix) {
  const e = expr.trim();
  if (!e) return null;
  // Soporta sumas/restas simples: ETIQUETA+1, VAR-2
  const parts = e.split(/(?=[+-])/);
  let total = 0;
  for (let part of parts) {
    let sign = 1;
    part = part.trim();
    if (part.startsWith('+')) part = part.slice(1).trim();
    else if (part.startsWith('-')) { sign = -1; part = part.slice(1).trim(); }
    if (!part) return null;
    let v = parseNumber(part, radix);
    if (v === null) {
      if (symbols[part] !== undefined) v = symbols[part];
      else if (symbols[part.toUpperCase()] !== undefined) v = symbols[part.toUpperCase()];
      else return null;
    }
    total += sign * v;
  }
  return total;
}

/** Texto legible de una palabra de 14 bits (desensamblado). */
export function disassemble(word) {
  const f = word & 0x7F; const d = (word >> 7) & 1; const hex = (n, w = 2) => '0x' + n.toString(16).toUpperCase().padStart(w, '0');
  const top6 = word >> 8;
  if (word === 0x0008) return 'RETURN';
  if (word === 0x0009) return 'RETFIE';
  if (word === 0x0063) return 'SLEEP';
  if (word === 0x0064) return 'CLRWDT';
  if ((word & 0x3F9F) === 0x0000) return 'NOP';
  if ((word & 0x3F80) === 0x0080) return `MOVWF ${hex(f)}`;
  if ((word & 0x3F80) === 0x0100) return 'CLRW';
  if ((word & 0x3F80) === 0x0180) return `CLRF ${hex(f)}`;
  for (const [n, o] of Object.entries(BYTE_OPS)) if (top6 === o) return `${n} ${hex(f)}, ${d ? 'F' : 'W'}`;
  if ((word >> 12) === 0b01) {
    const o = (word >> 10) & 0b1111; const b = (word >> 7) & 7;
    const n = Object.keys(BIT_OPS).find((k) => BIT_OPS[k] === o); return `${n} ${hex(f)}, ${b}`;
  }
  if ((word >> 11) === 0b100) return `CALL ${hex(word & 0x7FF, 3)}`;
  if ((word >> 11) === 0b101) return `GOTO ${hex(word & 0x7FF, 3)}`;
  const k = word & 0xFF;
  if ((word & 0x3F00) === 0x3000 || (word & 0x3F00) === 0x3100 || (word & 0x3F00) === 0x3200 || (word & 0x3F00) === 0x3300) return `MOVLW ${hex(k)}`;
  if ((word & 0x3C00) === 0x3400) return `RETLW ${hex(k)}`;
  if ((word & 0x3F00) === 0x3800) return `IORLW ${hex(k)}`;
  if ((word & 0x3F00) === 0x3900) return `ANDLW ${hex(k)}`;
  if ((word & 0x3F00) === 0x3A00) return `XORLW ${hex(k)}`;
  if ((word & 0x3E00) === 0x3C00) return `SUBLW ${hex(k)}`;
  if ((word & 0x3E00) === 0x3E00) return `ADDLW ${hex(k)}`;
  return `?? ${hex(word, 4)}`;
}
