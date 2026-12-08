// Emulador del núcleo medio PIC16F84A (4 MHz → 1 ciclo de instrucción = 1 µs).
import { PROGRAM_SIZE } from './assembler.js';

const STATUS = 0x03, PCL = 0x02, FSR = 0x04, INDF = 0x00, TMR0 = 0x01, PCLATH = 0x0A, INTCON = 0x0B, OPTION = 0x81;
const C = 0, DC = 1, Z = 2, RP0 = 5;
// Tabla de direcciones físicas: registros espejados entre bancos y RAM de propósito general 0x0C–0x4F (16F84A)
const PHYS = new Uint8Array(256).map((_, a) => {
  const low = a & 0x7F;
  if ([PCL, STATUS, FSR, PCLATH, INTCON].includes(low)) return low;
  if (low >= 0x0C && low <= 0x4F) return low;
  return a;
});

export class PIC16 {
  constructor() {
    this.program = new Uint16Array(PROGRAM_SIZE).fill(0x3FFF);
    this.ram = new Uint8Array(256);
    this.reset();
  }

  load(memory) { this.program = memory; this.reset(); }

  reset() {
    this.ram.fill(0);
    // Valores de reset (power-on) según la hoja de datos
    this.ram[STATUS] = 0x18; // TO=1, PD=1
    this.ram[0x85] = 0x1F;   // TRISA
    this.ram[0x86] = 0xFF;   // TRISB
    this.ram[OPTION] = 0xFF;
    this.w = 0; this.pc = 0; this.stack = new Array(8).fill(0); this.sp = 0; this.depth = 0;
    this.cycles = 0; this.instructions = 0; this.prescale = 0;
    this.events = []; // avisos: desborde de pila, salida del programa, etc.
    this.sleeping = false;
  }

  /** Dirección física de un operando de 7 bits según el banco (RP0) y el direccionamiento indirecto. */
  addr(f) {
    if (f === INDF) return this.ram[FSR];
    const bank = (this.ram[STATUS] >> RP0) & 1;
    return (bank << 7) | f;
  }

  // Registros compartidos entre bancos (espejados)
  phys(a) { return PHYS[a & 0xFF]; }

  read(a) {
    a = this.phys(a);
    if (a === INDF || a === 0x80) return 0; // leer INDF con FSR=0 da 0
    if (a === PCL) return this.pc & 0xFF;
    return this.ram[a];
  }

  write(a, v, updatePc = true) {
    a = this.phys(a); v &= 0xFF;
    if (a === INDF || a === 0x80) return;
    if (a === PCL) { this.ram[PCL] = v; if (updatePc) this.pcWrite = ((this.ram[PCLATH] & 0x1F) << 8) | v; return; }
    if (a === STATUS) { this.ram[STATUS] = (this.ram[STATUS] & 0x18) | (v & 0xE7); return; } // TO y PD son de solo lectura
    if (a === TMR0) this.prescale = 0;
    this.ram[a] = v;
  }

  setFlag(bit, on) { if (on) this.ram[STATUS] |= (1 << bit); else this.ram[STATUS] &= ~(1 << bit); }
  flag(bit) { return (this.ram[STATUS] >> bit) & 1; }

  push(v) {
    this.stack[this.sp] = v; this.sp = (this.sp + 1) & 7; this.depth += 1;
    if (this.depth > 8) { this.events.push({ type: 'stackOverflow', pc: this.pc }); this.depth = 8; }
  }
  pop() {
    this.sp = (this.sp + 7) & 7;
    if (this.depth === 0) this.events.push({ type: 'stackUnderflow', pc: this.pc });
    this.depth = Math.max(0, this.depth - 1);
    return this.stack[this.sp];
  }

  tickTimer(cycles) {
    const opt = this.ram[OPTION];
    if (opt & 0x20) return; // T0CS=1: TMR0 cuenta flancos externos en RA4
    const psa = (opt >> 3) & 1; const ratio = psa ? 1 : 2 << (opt & 7);
    for (let i = 0; i < cycles; i++) {
      this.prescale += 1;
      if (this.prescale >= ratio) {
        this.prescale = 0;
        const n = (this.ram[TMR0] + 1) & 0xFF; this.ram[TMR0] = n;
        if (n === 0) this.ram[INTCON] |= 0x04; // T0IF
      }
    }
  }

  /** Ejecuta una instrucción. Devuelve los ciclos consumidos. */
  step() {
    if (this.sleeping) { this.cycles += 1; return 1; }
    const pcBefore = this.pc;
    const word = this.program[this.pc];
    if (word === 0x3FFF && !this.outOfProgramWarned) { this.events.push({ type: 'erased', pc: this.pc }); this.outOfProgramWarned = true; }
    this.pc = (this.pc + 1) % PROGRAM_SIZE;
    this.pcWrite = null;
    let cycles = 1;
    const f = word & 0x7F; const d = (word >> 7) & 1; const top6 = word >> 8;
    const store = (v) => { if (d) this.write(this.addr(f), v); else this.w = v & 0xFF; };
    const val = () => this.read(this.addr(f));

    if ((word >> 12) === 0b00) {
      if (top6 === 0) {
        if (word & 0x80) this.write(this.addr(f), this.w);                  // MOVWF
        else if (word === 0x0008) { this.pc = this.pop(); cycles = 2; }     // RETURN
        else if (word === 0x0009) { this.pc = this.pop(); this.ram[INTCON] |= 0x80; cycles = 2; } // RETFIE
        else if (word === 0x0063) { this.sleeping = true; this.setFlag(3, 0); }              // SLEEP
        else if (word === 0x0064) { this.ram[STATUS] |= 0x18; }                               // CLRWDT
        // NOP: no hace nada
      } else if (top6 === 0b000001) {
        if (d) this.write(this.addr(f), 0); else this.w = 0;                // CLRF / CLRW
        this.setFlag(Z, 1);
      } else {
        const a = val(); let r;
        switch (top6) {
          case 0b000111: { r = a + this.w; this.setFlag(C, r > 0xFF); this.setFlag(DC, ((a & 0xF) + (this.w & 0xF)) > 0xF); r &= 0xFF; this.setFlag(Z, r === 0); store(r); break; } // ADDWF
          case 0b000010: { r = (a - this.w) & 0x1FF; this.setFlag(C, a >= this.w); this.setFlag(DC, (a & 0xF) >= (this.w & 0xF)); r &= 0xFF; this.setFlag(Z, r === 0); store(r); break; } // SUBWF
          case 0b000101: r = a & this.w; this.setFlag(Z, r === 0); store(r); break; // ANDWF
          case 0b000100: r = a | this.w; this.setFlag(Z, r === 0); store(r); break; // IORWF
          case 0b000110: r = a ^ this.w; this.setFlag(Z, r === 0); store(r); break; // XORWF
          case 0b001001: r = (~a) & 0xFF; this.setFlag(Z, r === 0); store(r); break; // COMF
          case 0b000011: r = (a - 1) & 0xFF; this.setFlag(Z, r === 0); store(r); break; // DECF
          case 0b001010: r = (a + 1) & 0xFF; this.setFlag(Z, r === 0); store(r); break; // INCF
          case 0b001000: r = a; this.setFlag(Z, r === 0); store(r); break; // MOVF
          case 0b001011: r = (a - 1) & 0xFF; store(r); if (r === 0) { this.skip(); cycles = 2; } break; // DECFSZ
          case 0b001111: r = (a + 1) & 0xFF; store(r); if (r === 0) { this.skip(); cycles = 2; } break; // INCFSZ
          case 0b001101: { const c = this.flag(C); this.setFlag(C, a & 0x80); store(((a << 1) | c) & 0xFF); break; } // RLF
          case 0b001100: { const c = this.flag(C); this.setFlag(C, a & 1); store((a >> 1) | (c << 7)); break; } // RRF
          case 0b001110: store(((a & 0x0F) << 4) | (a >> 4)); break; // SWAPF
          default: break;
        }
      }
    } else if ((word >> 12) === 0b01) {
      const op = (word >> 10) & 3; const b = (word >> 7) & 7; const a = this.addr(f);
      if (op === 0) this.write(a, this.read(a) & ~(1 << b));       // BCF
      else if (op === 1) this.write(a, this.read(a) | (1 << b));   // BSF
      else if (op === 2) { if (!((this.read(a) >> b) & 1)) { this.skip(); cycles = 2; } } // BTFSC
      else if (!(((this.read(a) >> b) & 1) === 0)) { this.skip(); cycles = 2; }           // BTFSS
    } else if ((word >> 12) === 0b10) {
      const k = word & 0x7FF; const hi = (this.ram[PCLATH] & 0x18) << 8;
      if (word & 0x800) { this.pc = (hi | k) % PROGRAM_SIZE; }               // GOTO
      else { this.push(this.pc); this.pc = (hi | k) % PROGRAM_SIZE; }         // CALL
      cycles = 2;
    } else {
      const k = word & 0xFF;
      if ((word & 0x3C00) === 0x3000) this.w = k;                                          // MOVLW
      else if ((word & 0x3C00) === 0x3400) { this.w = k; this.pc = this.pop(); cycles = 2; } // RETLW
      else if ((word & 0x3F00) === 0x3800) { this.w |= k; this.setFlag(Z, this.w === 0); }  // IORLW
      else if ((word & 0x3F00) === 0x3900) { this.w &= k; this.setFlag(Z, this.w === 0); }  // ANDLW
      else if ((word & 0x3F00) === 0x3A00) { this.w ^= k; this.setFlag(Z, this.w === 0); }  // XORLW
      else if ((word & 0x3E00) === 0x3C00) { const r = k - this.w; this.setFlag(C, k >= this.w); this.setFlag(DC, (k & 0xF) >= (this.w & 0xF)); this.w = r & 0xFF; this.setFlag(Z, this.w === 0); } // SUBLW
      else if ((word & 0x3E00) === 0x3E00) { const r = k + this.w; this.setFlag(C, r > 0xFF); this.setFlag(DC, ((k & 0xF) + (this.w & 0xF)) > 0xF); this.w = r & 0xFF; this.setFlag(Z, this.w === 0); } // ADDLW
    }
    if (this.pcWrite !== null && this.pcWrite !== undefined) { this.pc = this.pcWrite % PROGRAM_SIZE; cycles = 2; }
    this.ram[PCL] = this.pc & 0xFF;
    this.cycles += cycles; this.instructions += 1;
    this.tickTimer(cycles);
    this.lastPc = pcBefore;
    return cycles;
  }

  skip() { this.pc = (this.pc + 1) % PROGRAM_SIZE; }

  /** Pines de salida de PORTB: 1 encendido, 0 apagado, null = configurado como entrada. */
  portB() {
    const tris = this.ram[0x86]; const lat = this.ram[0x06];
    return Array.from({ length: 8 }, (_, i) => ((tris >> i) & 1 ? null : (lat >> i) & 1));
  }
}
