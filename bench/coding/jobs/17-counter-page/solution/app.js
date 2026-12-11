import { Counter } from './counter.js';

const counter = new Counter();
const $ = (id) => document.getElementById(id);
const show = () => { $('count').textContent = counter.value; };
$('plus').addEventListener('click', () => { counter.increment(); show(); });
$('minus').addEventListener('click', () => { counter.decrement(); show(); });
$('reset').addEventListener('click', () => { counter.reset(); show(); });
$('step').addEventListener('input', () => { counter.setStep(Number($('step').value)); });
show();
