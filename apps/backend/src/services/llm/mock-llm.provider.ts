import {
  ChatMessage,
  ILLMProvider,
  LLMCompletionOptions,
  LLMCompletionResult,
} from './llm.interface';

export class MockLLMProvider implements ILLMProvider {
  readonly name: string;
  readonly defaultModel: string;
  readonly isAvailable = true;
  readonly supportsVision = true;
  private customResponse?: string;

  constructor(name = 'mock', defaultModel = 'mock-model') {
    this.name = name;
    this.defaultModel = defaultModel;
  }

  setMockResponse(response: string) {
    this.customResponse = response;
  }

  async chatCompletion(
    _messages: ChatMessage[],
    _options?: LLMCompletionOptions
  ): Promise<LLMCompletionResult> {
    if (this.customResponse) {
      return {
        content: this.customResponse,
        model: this.defaultModel,
        provider: this.name,
        promptTokens: 100,
        completionTokens: 50,
      };
    }

    const promptCombined = _messages.map((m) => m.content).join('\n');
    const isMCQ = promptCombined.includes('choices') && promptCombined.includes('correct_answer_id');

    if (isMCQ) {
      // Honor "Generate EXACTLY N questions" so multi-question flows
      // (navigation, autosave, scoring) can be exercised end to end.
      const countMatch = promptCombined.match(/EXACTLY\s+(\d+)\s+questions/i);
      const questionCount = Math.min(Math.max(Number(countMatch?.[1] ?? 1), 1), 20);

      const mockMCQ = JSON.stringify({
        questions: Array.from({ length: questionCount }, (_, index) => {
          const n = index + 1;
          return {
            question_id: `mock_mcq_${n}`,
            question:
              n === 1
                ? 'What is the primary benefit of Write-Ahead Logging (WAL) in SQLite?'
                : `Mock question ${n}: which statement about SQLite storage is accurate?`,
            choices: [
              { choice_id: 'A', option_text: n === 1 ? 'Concurrent reads while writes occur' : `Accurate statement ${n}` },
              { choice_id: 'B', option_text: n === 1 ? 'Disables ACID compliance' : `Inaccurate statement ${n}-B` },
              { choice_id: 'C', option_text: n === 1 ? 'Decreases disk storage by 90%' : `Inaccurate statement ${n}-C` },
              { choice_id: 'D', option_text: n === 1 ? 'Replaces the file system entirely' : `Inaccurate statement ${n}-D` },
            ],
            correct_answer_id: 'A',
            explanation:
              n === 1
                ? 'WAL mode allows concurrent readers while a write transaction is executing.'
                : `Choice A is the accurate statement for mock question ${n}.`,
          };
        }),
      });

      return {
        content: mockMCQ,
        model: this.defaultModel,
        provider: this.name,
        promptTokens: 100,
        completionTokens: 50,
      };
    }

    // Default mock JSON response suitable for code quiz generation
    const mockJson = JSON.stringify({
      questions: [
        {
          question_id: 'mock_cq_1',
          question: 'What is the purpose of WAL mode in SQLite as implemented in this database setup?',
          code_snippet: {
            file_path: 'apps/backend/src/db/index.ts',
            start_line: 9,
            end_line: 12,
            code: "sqlite.pragma('journal_mode = WAL');\nsqlite.pragma('foreign_keys = ON');",
          },
          difficulty: 'medium',
          expected_concepts: ['Write-Ahead Logging', 'concurrent readers', 'crash recovery'],
        },
      ],
    });

    return {
      content: mockJson,
      model: this.defaultModel,
      provider: this.name,
      promptTokens: 100,
      completionTokens: 50,
    };
  }
}
