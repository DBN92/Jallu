import { describe, expect, it } from 'vitest';
import * as elm from '../../../scripts/obd-elm.mjs';

describe('OBD2 (ELM327): só leitura', () => {
  it('recusa qualquer pedido que mude o carro', () => {
    for (const ok of ['ATZ', 'ATRV', '0100', '0101', '03', '07', '0A', '01A6', 'ATDPN']) expect(elm.SAFE.test(ok)).toBe(true);
    for (const bad of ['04', 'ATPP', '2E', '14FF00', '3E00', 'ATMA', '0100\r04']) expect(elm.SAFE.test(bad)).toBe(false);
  });
  it('bateria e protocolo', () => {
    expect(elm.voltage('12.4V\r\r>')).toBe(12.4);
    expect(elm.voltage('?\r>')).toBeNull();
    expect(elm.protocol('A6\r\r>')).toEqual({ id: '6', name: 'CAN 11 bit 500 kbps', can: true });
    expect(elm.protocol('3\r>')?.can).toBe(false);
  });
  it('carro sem resposta', () => {
    expect(elm.noAnswer('SEARCHING...\rUNABLE TO CONNECT\r\r>')).toBe(true);
    expect(elm.noAnswer('NO DATA\r\r>')).toBe(true);
    expect(elm.noAnswer('41 00 BE 3E B8 13 \r\r>')).toBe(false);
  });
  it('PIDs suportados (duas unidades respondendo)', () => {
    const sup = elm.supported({ '00': 'SEARCHING...\r41 00 BE 3E B8 13 \r41 00 98 18 80 01 \r\r>', '20': '41 20 80 01 A0 01\r>' });
    expect(sup).toContain('01');
    expect(sup).toContain('05');
    expect(sup).toContain('20');
    expect(sup).toContain('21');
    expect(sup).toContain('31');
    expect(sup).not.toContain('02');
  });
  it('luz de defeito e códigos (CAN, mensagem longa e curta)', () => {
    expect(elm.mil('41 01 82 07 E5 00 \r>')).toEqual({ on: true, count: 2 });
    expect(elm.mil('41 01 00 07 E5 00 \r>')).toEqual({ on: false, count: 0 });
    expect(elm.dtcs('43 02 01 33 03 01 \r\r>')).toEqual(['P0133', 'P0301']);
    expect(elm.dtcs('00A\r0: 43 04 01 33 C1 23 \r1: 03 01 42 17 00 00 \r\r>')).toEqual(['P0133', 'U0123', 'P0301', 'C0217']);
    expect(elm.dtcs('43 00 \r\r>')).toEqual([]);
    expect(elm.dtcs('47 01 04 20 \r>', '07')).toEqual(['P0420']);
    // protocolo antigo: de 3 em 3, sem a quantidade
    expect(elm.dtcs('43 01 33 00 00 00 00\r>', '03', false)).toEqual(['P0133']);
  });
  it('km e temperatura', () => {
    expect(elm.distance('41 31 30 39 \r>', '31')).toBe(12345);
    expect(elm.distance('41 A6 00 05 05 DE \r>', 'A6')).toBe(32918);
    expect(elm.distance('NO DATA\r>', '31')).toBeNull();
    expect(elm.coolant('41 05 7B \r>')).toBe(83);
  });
});
