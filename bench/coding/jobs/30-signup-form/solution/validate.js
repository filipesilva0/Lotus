export function validate({ name = '', email = '', password = '', confirm = '' } = {}) {
  const e = {};
  if (!String(name).trim()) e.name = 'Please enter your name.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) e.email = 'Please enter a valid email address.';
  if (String(password).length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) e.password = 'Use at least 8 characters with a letter and a number.';
  if (confirm !== password) e.confirm = 'The passwords do not match.';
  return e;
}
