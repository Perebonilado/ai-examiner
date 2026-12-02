import { CoreMessage, Message } from 'ai';
import { Schema, ZodTypeAny, z } from 'zod';

export interface GenerateObjectModel<T extends ZodTypeAny> {
  schemaName: string;
  schemaDescription?: string;
  schema: T;
  prompt?: string;
  messages?: CoreMessage[] | Omit<Message, 'id'>[];
}

export type GenerateObjectResult<TSchema extends ZodTypeAny> = {
  object: z.infer<TSchema>;
};

export type GenerateTextModel = Omit<
  GenerateObjectModel<any>,
  'schemaName' | 'schemaDescription' | 'schema' | 'schemaKey'
>;

export interface ModelOptions {
  model?: string;
  /** 'off' answers straight away without thinking first: much faster for short, simple writing.
   *  Only some models accept it (Haiku does). Left out, the model decides. */
  thinking?: 'off';
}

export interface AI {
  generateObject<SchemaType extends ZodTypeAny>(
    args: GenerateObjectModel<SchemaType>,
    options?: ModelOptions
  ): Promise<GenerateObjectResult<SchemaType>>;
  generateText(args: GenerateTextModel, options?: ModelOptions): Promise<string>;
}
