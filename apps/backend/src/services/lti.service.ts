import crypto from 'node:crypto';
import { db } from '../db/index';
import { ltiPlatforms, ltiLineItems } from '../db/schema/index';
import { LtiGradePassbackInput } from '@quiz-forge/shared';

export class LtiError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public code: string
  ) {
    super(message);
    this.name = 'LtiError';
  }
}

export class LtiService {
  /**
   * Registers a new LTI 1.3 Platform (e.g. Canvas, Moodle, Blackboard).
   */
  async registerPlatform(
    input: {
      name: string;
      issuer: string;
      clientId: string;
      authEndpoint: string;
      tokenEndpoint: string;
      keySetEndpoint: string;
      deploymentId: string;
    },
    database = db
  ): Promise<{ id: string; name: string; issuer: string; createdAt: string }> {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    database
      .insert(ltiPlatforms)
      .values({
        id,
        name: input.name,
        issuer: input.issuer,
        clientId: input.clientId,
        authEndpoint: input.authEndpoint,
        tokenEndpoint: input.tokenEndpoint,
        keySetEndpoint: input.keySetEndpoint,
        deploymentId: input.deploymentId,
        createdAt,
      })
      .run();

    return {
      id,
      name: input.name,
      issuer: input.issuer,
      createdAt,
    };
  }

  /**
   * Lists all registered LTI 1.3 Platforms.
   */
  async listPlatforms(database = db) {
    return database.select().from(ltiPlatforms).all();
  }

  /**
   * Links a QuizForge quiz to an LMS LineItem URL for automated grade passback.
   */
  async linkLineItem(
    input: {
      platformId: string;
      quizId: string;
      lineItemUrl: string;
      resourceLinkId: string;
    },
    database = db
  ) {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    database
      .insert(ltiLineItems)
      .values({
        id,
        platformId: input.platformId,
        quizId: input.quizId,
        lineItemUrl: input.lineItemUrl,
        resourceLinkId: input.resourceLinkId,
        createdAt,
      })
      .run();

    return {
      id,
      platformId: input.platformId,
      quizId: input.quizId,
      lineItemUrl: input.lineItemUrl,
      createdAt,
    };
  }

  /**
   * LTI AGS delivery requires platform-specific OAuth2 client credentials and
   * signed requests. It is intentionally not reported as delivered until a
   * real transport is configured.
   */
  async submitGradePassback(
    _input: LtiGradePassbackInput,
    _userId: string,
    _database = db
  ): Promise<never> {
    throw new LtiError(
      'LTI grade passback is not configured. No score was sent to the LMS.',
      501,
      'LTI_DELIVERY_NOT_CONFIGURED'
    );
  }
}

export const ltiService = new LtiService();
