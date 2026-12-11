import { Router } from './router.js';

export const app = new Router()
  .add('GET', '/', () => ({ status: 200, body: 'Home' }))
  .add('GET', '/users/:id', ({ params }) => ({ status: 200, body: `User ${params.id}` }));
