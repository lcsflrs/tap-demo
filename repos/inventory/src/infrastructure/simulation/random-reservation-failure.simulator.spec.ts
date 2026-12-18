import { describe, expect, it } from 'bun:test';
import {
  RandomReservationFailureSimulator,
  parseFailureRate,
} from './random-reservation-failure.simulator';

describe('simulação de falha de reserva', () => {
  it('ausente, vazio ou inválido vira 0 (com aviso no inválido)', () => {
    const warnings: string[] = [];
    const logger = { warn: (m: string) => warnings.push(m) };
    expect(parseFailureRate(undefined, logger)).toBe(0);
    expect(parseFailureRate('', logger)).toBe(0);
    expect(parseFailureRate('abc', logger)).toBe(0);
    expect(parseFailureRate('1.5', logger)).toBe(0);
    expect(parseFailureRate('0.15', logger)).toBe(0.15);
    expect(warnings).toHaveLength(2);
  });

  it('taxa 0 nunca falha; taxa positiva falha abaixo do sorteio', () => {
    expect(new RandomReservationFailureSimulator(0, () => 0).shouldFail()).toBe(
      false,
    );
    const sim = new RandomReservationFailureSimulator(0.15, () => 0.1);
    expect(sim.shouldFail()).toBe(true);
    expect(
      new RandomReservationFailureSimulator(0.15, () => 0.2).shouldFail(),
    ).toBe(false);
  });
});
