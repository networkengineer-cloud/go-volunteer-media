import { describe, expect, it } from 'vitest';
import { isPhoneNumber } from './phoneNumber';

describe('isPhoneNumber', () => {
  it.each(['(123) 456-7890', '(123)456-7890', '123-456-7890', '123.456.7890', '123 456 7890', '1234567890', '+1-123-456-7890', '1 (123) 456-7890'])(
    'accepts %s',
    (phone) => expect(isPhoneNumber(phone)).toBe(true),
  );
  it.each(['', '456-7890', '123-456-789', '555-456-78901', '+44 20 7946 0958', '123-456-7890 x5', 'call me'])(
    'refuses %j',
    (phone) => expect(isPhoneNumber(phone)).toBe(false),
  );
});
