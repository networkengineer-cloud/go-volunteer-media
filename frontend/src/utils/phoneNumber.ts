// Whether this is a US number, however its digits are set apart: (123) 456-7890,
// 123.456.7890, +1 123 456 7890. Both looks' settings use it, so that a number
// saved in one can be saved in the other.
export const isPhoneNumber = (phone: string) => /^(\+?1)?\d{10}$/.test(phone.replace(/[\s().-]/g, ''));
