// The sales site needs almost no script: it reads fine without it. This only hides the contact button if no address is set.
const c = document.getElementById('contact');
if (c && /^mailto:\?/.test(c.getAttribute('href'))) c.textContent = 'Contact us from your boss dashboard';
document.querySelectorAll('a[href^="#"]').forEach((a) => a.addEventListener('click', () => {
  const d = document.querySelector(a.getAttribute('href'));
  if (d?.tagName === 'DETAILS') d.open = true;
}));
