import { Counter } from './counter.js';

const counter = new Counter();
const show = () => { document.getElementById('count').textContent = counter.value; };
document.getElementById('plus').addEventListener('click', () => { counter.increment(); show(); });
document.getElementById('minus').addEventListener('click', () => { counter.decrement(); show(); });
show();
