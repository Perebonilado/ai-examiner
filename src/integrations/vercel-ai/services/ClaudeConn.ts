import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import Anthropic, { APIUserAbortError } from '@anthropic-ai/sdk';
import {
  AI,
  GenerateObjectModel,
  GenerateObjectResult,
  GenerateTextModel,
  ModelOptions,
} from './AI';
import { EnvironmentVariables } from 'src/EnvironmentVariables';
import { zodSchema } from 'ai';
import { ZodTypeAny } from 'zod';

export const CLAUDE_CONN = Symbol('CLAUDE_CONN');

const DEFAULT_MODEL = 'claude-sonnet-5-5';
const MAX_TOKENS = 16000;
// Re-runs the request on a fallback model if Claude declines it.
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * Why a Claude call failed, in Claude's own words ("400 prompt is too long: ...", "429 rate
 * limited", "Claude response was truncated ..."), looking through the errors it was wrapped in.
 * Undefined when there's nothing more specific than the wrapper's own message.
 */
export function failureReason(error: unknown): string | undefined {
  let current: any = error;
  let reason: string | undefined;
  for (let depth = 0; current && depth < 8; depth++) {
    const apiMessage = current?.error?.error?.message;
    if (typeof apiMessage === 'string' && apiMessage) {
      return [current.status, apiMessage].filter(Boolean).join(' ');
    }
    if (
      current instanceof Error &&
      !(current instanceof HttpException) &&
      current.message
    ) {
      reason = current.message;
    }
    current = current.cause;
  }
  return reason;
}

export interface StreamTextArgs {
  system?: string;
  /** Cache the system prompt (worth it when it is long and reused, e.g. a whole document). */
  cacheSystem?: boolean;
  messages: Anthropic.Beta.BetaMessageParam[];
  effort?: 'low' | 'medium' | 'high';
  maxTokens?: number;
  /** Defaults to the model the rest of the app uses. */
  model?: string;
  /** Aborting stops generation (and billing) straight away. */
  signal?: AbortSignal;
  onText: (text: string) => void;
  /** Called when the model starts thinking before it writes. */
  onThinking?: () => void;
}

export interface StreamTextResult {
  text: string;
  /** end_turn, max_tokens, refusal, ...; null when aborted. */
  stopReason: string | null;
  aborted: boolean;
  model?: string;
  usage?: Anthropic.Beta.BetaUsage;
}

@Injectable()
export class ClaudeConn implements AI {
  constructor() {
    this.client = new Anthropic({
      apiKey: EnvironmentVariables.config.anthropicApiKey,
      maxRetries: 3,
    });
  }

  private readonly client: Anthropic;
  private readonly logger = new Logger('Claude');

  public async generateObject<SchemaType extends ZodTypeAny>(
    args: GenerateObjectModel<SchemaType>,
    options?: ModelOptions,
  ): Promise<GenerateObjectResult<SchemaType>> {
    try {
      // Project schemas are zod v3, so convert them to JSON schema ourselves
      // instead of using the SDK's zod v4 helper.
      const { $schema, ...jsonSchema } = zodSchema(args.schema)
        .jsonSchema as Record<string, unknown>;

      const text = await this.createMessage(args, options, {
        type: 'json_schema',
        schema: jsonSchema,
      });

      return { object: args.schema.parse(JSON.parse(text)) };
    } catch (error) {
      this.logger.warn(
        `generateObject failed: ${failureReason(error) ?? 'unknown error'}`,
      );
      // The cause lets a caller tell "Claude is busy" from other failures. The message stays
      // general because students can see it.
      throw new HttpException(
        'Claude: Failed to generate object',
        HttpStatus.BAD_REQUEST,
        { cause: error },
      );
    }
  }

  public async generateText(
    args: GenerateTextModel,
    options?: ModelOptions,
  ): Promise<string> {
    try {
      return await this.createMessage(args, options);
    } catch (error) {
      this.logger.warn(
        `generateText failed: ${failureReason(error) ?? 'unknown error'}`,
      );
      throw new HttpException(
        'Claude: Failed to generate text',
        HttpStatus.BAD_REQUEST,
        { cause: error },
      );
    }
  }

  /**
   * Streams a reply, calling onText for each piece as it is written. Resolves once the reply is
   * complete or aborted; throws on API errors.
   */
  public async streamText(args: StreamTextArgs): Promise<StreamTextResult> {
    let text = '';
    const stream = this.client.beta.messages.stream(
      {
        model: args.model || DEFAULT_MODEL,
        max_tokens: args.maxTokens ?? MAX_TOKENS,
        betas: [FALLBACK_BETA],
        fallbacks: 'default',
        system: args.system
          ? [
              {
                type: 'text',
                text: args.system,
                ...(args.cacheSystem
                  ? { cache_control: { type: 'ephemeral' as const } }
                  : {}),
              },
            ]
          : undefined,
        messages: args.messages,
        ...(args.effort ? { output_config: { effort: args.effort } } : {}),
      },
      { signal: args.signal },
    );

    try {
      for await (const event of stream) {
        if (
          event.type === 'content_block_start' &&
          event.content_block.type === 'thinking'
        ) {
          args.onThinking?.();
        } else if (
          event.type === 'content_block_delta' &&
          event.delta.type === 'text_delta' &&
          event.delta.text
        ) {
          text += event.delta.text;
          args.onText(event.delta.text);
        }
      }
      const final = await stream.finalMessage();
      return {
        text,
        stopReason: final.stop_reason,
        aborted: false,
        model: final.model,
        usage: final.usage,
      };
    } catch (error) {
      if (error instanceof APIUserAbortError || args.signal?.aborted) {
        return { text, stopReason: null, aborted: true };
      }
      throw error;
    }
  }

  private async createMessage(
    args: GenerateTextModel,
    options?: ModelOptions,
    format?: Anthropic.Beta.BetaJSONOutputFormat,
  ): Promise<string> {
    const { system, messages } = this.toAnthropicMessages(args);

    const response = await this.client.beta.messages.create({
      model: options?.model || DEFAULT_MODEL,
      max_tokens: MAX_TOKENS,
      // Re-runs the request on a fallback model if Claude declines it.
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      system: system || undefined,
      messages,
      ...(options?.thinking === 'off'
        ? { thinking: { type: 'disabled' as const } }
        : {}),
      ...(format ? { output_config: { format } } : {}),
    });

    if (response.stop_reason === 'refusal') {
      throw new Error(
        `Claude refused the request: ${response.stop_details?.category ?? 'unknown'}`,
      );
    }
    if (response.stop_reason === 'max_tokens') {
      throw new Error('Claude response was truncated (max_tokens reached)');
    }

    return response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }

  private toAnthropicMessages(args: GenerateTextModel): {
    system: string;
    messages: Anthropic.Beta.BetaMessageParam[];
  } {
    const systemParts: string[] = [];
    const messages: Anthropic.Beta.BetaMessageParam[] = [];

    if (args.prompt) {
      messages.push({ role: 'user', content: args.prompt });
    }

    for (const message of args.messages ?? []) {
      if (message.role === 'system') {
        systemParts.push(this.contentToText(message.content));
      } else if (message.role === 'user' || message.role === 'assistant') {
        const content = this.toContentBlocks(message.content);
        if (content.length) {
          messages.push({ role: message.role, content });
        }
      }
    }

    // Chat history can start with an assistant greeting; the API expects the
    // conversation to open with a user turn.
    if (messages[0]?.role === 'assistant') {
      messages.unshift({ role: 'user', content: '(Conversation start)' });
    }

    return { system: systemParts.join('\n\n'), messages };
  }

  private contentToText(content: unknown): string {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (part?.type === 'text' ? part.text : ''))
        .join('');
    }
    return '';
  }

  private toContentBlocks(
    content: unknown,
  ): Anthropic.Beta.BetaContentBlockParam[] {
    const parts = typeof content === 'string'
      ? [{ type: 'text', text: content }]
      : Array.isArray(content)
        ? content
        : [];

    const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
    for (const part of parts) {
      if (part?.type === 'text' && part.text?.trim()) {
        blocks.push({ type: 'text', text: part.text });
      } else if (part?.type === 'image') {
        blocks.push(this.toImageBlock(part.image));
      }
    }
    return blocks;
  }

  private toImageBlock(image: unknown): Anthropic.Beta.BetaImageBlockParam {
    const value = image instanceof URL ? image.toString() : image;

    if (typeof value === 'string') {
      const dataUrl = value.match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
      if (dataUrl) {
        return {
          type: 'image',
          source: {
            type: 'base64',
            media_type: dataUrl[1].toLowerCase() as
              | 'image/jpeg'
              | 'image/png'
              | 'image/gif'
              | 'image/webp',
            data: dataUrl[2],
          },
        };
      }
      if (/^https?:\/\//i.test(value)) {
        return { type: 'image', source: { type: 'url', url: value } };
      }
    }

    throw new Error('Claude: unsupported image input');
  }
}
