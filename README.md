# PIC16 Lab

**Live:** https://wallerbotics.github.io/pic16-lab/

An assembler and simulator for the PIC16F84A that runs in the browser. It loads the Assembly programs from my [microcontroladores](https://github.com/wallerbotics/microcontroladores) repo, assembles them to 14-bit machine code and runs them cycle by cycle at 4 MHz.

## Features

- MPASM-style assembler: `EQU`, `ORG`, `END`, labels, and `.N`, `d''`, `h''`, `b''`, `0x` numbers (default radix hex). It reports errors per line.
- Full mid-range instruction set (35 instructions), with bank switching (RP0), INDF/FSR, the 8-level stack and the TMR0 prescaler.
- Editor with syntax highlighting, breakpoints, and an address and opcode for each line.
- Run speeds: 8 instr/s, 200 instr/s, real time (1 µs per cycle) and max. Keyboard: F5 to run or pause, F10 to step.
- Panels:
  - CPU registers and flags.
  - Call stack.
  - Watch list of your own `EQU` variables.
  - Full RAM map.
  - PORTB LEDs and a traffic light.
- English and Spanish.

## Examples

The original programs (Semaforo, Delay, Subrutina, Operaciones and Retardos) load from the menu. The simulator shows how long each routine really takes and what every register holds as it runs.

The **SemaforoCompleto.asm** example is new. It is a full red/yellow/green cycle (3 s / 3 s / 1 s) on RB0–RB2, built on the 1 ms routine.

## Run locally

Static files, no build step:

```bash
python3 -m http.server 8000
```
