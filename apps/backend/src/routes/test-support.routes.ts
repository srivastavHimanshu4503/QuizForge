import { FastifyPluginAsync } from 'fastify';
import { emailSender, InMemoryEmailSender } from '../services/email/email.service';

/**
 * Helpers for browser tests, which run the API in a separate process and
 * cannot read its memory. Registered only when NODE_ENV is 'test' (see
 * app.ts); in that mode no real email is ever sent.
 */
export const testSupportRoutes: FastifyPluginAsync = async (app) => {
  // GET /api/__test__/latest-email?to=<address>
  app.get<{ Querystring: { to?: string } }>('/latest-email', async (request, reply) => {
    if (!(emailSender instanceof InMemoryEmailSender) || !request.query.to) {
      return reply.status(404).send({ success: false });
    }
    const message = emailSender.latestFor(request.query.to);
    if (!message) {
      return reply.status(404).send({ success: false });
    }
    return reply.send({
      success: true,
      data: { subject: message.subject, text: message.text },
    });
  });
};
