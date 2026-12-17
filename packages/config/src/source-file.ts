import { readFile } from 'node:fs/promises';
import { isNode, LineCounter, parseDocument, type Document } from 'yaml';
import type { z } from 'zod';
import { type ConfigIssue, formatPath } from './issues.js';

/**
 * A parsed YAML or JSON file that remembers where every value came from, so that
 * validation errors point at a line and column.
 */
export class SourceFile {
  private constructor(
    readonly relativePath: string,
    private readonly document: Document,
    private readonly lines: LineCounter,
  ) {}

  /** Reads and parses a file. JSON is parsed by the same parser, since JSON is valid YAML. */
  static async read(absolutePath: string, relativePath: string): Promise<SourceFile> {
    const text = await readFile(absolutePath, 'utf8');
    return SourceFile.parse(text, relativePath);
  }

  static parse(text: string, relativePath: string): SourceFile {
    const lines = new LineCounter();
    const document = parseDocument(text, { lineCounter: lines, prettyErrors: true });
    return new SourceFile(relativePath, document, lines);
  }

  /** Syntax errors reported by the parser. */
  syntaxIssues(): ConfigIssue[] {
    return this.document.errors.map((error) => {
      const position = error.linePos?.[0];
      return {
        level: 'error',
        file: this.relativePath,
        ...(position ? { line: position.line, column: position.col } : {}),
        message: (error.message.split('\n')[0] ?? error.message).replace(
          / at line \d+, column \d+:?$/,
          '',
        ),
      };
    });
  }

  /** The file contents as plain JavaScript values. */
  value(): unknown {
    return this.document.toJS();
  }

  /** Builds an issue located at a field. Falls back to the closest parent that exists. */
  issueAt(path: readonly PropertyKey[], message: string, level: ConfigIssue['level'] = 'error') {
    const issue: ConfigIssue = { level, file: this.relativePath, message };
    if (path.length > 0) issue.path = formatPath(path);
    for (let depth = path.length; depth >= 0; depth--) {
      const node: unknown = this.document.getIn(path.slice(0, depth), true);
      if (isNode(node) && node.range) {
        const position = this.lines.linePos(node.range[0]);
        issue.line = position.line;
        issue.column = position.col;
        break;
      }
    }
    return issue;
  }

  /** Validates the file against a schema and returns the parsed value or located issues. */
  validate<Schema extends z.ZodType>(
    schema: Schema,
  ): { data: z.output<Schema>; issues: [] } | { data: undefined; issues: ConfigIssue[] } {
    const syntax = this.syntaxIssues();
    if (syntax.length > 0) return { data: undefined, issues: syntax };

    const result = schema.safeParse(this.value());
    if (result.success) return { data: result.data, issues: [] };
    return {
      data: undefined,
      issues: result.error.issues.map((issue) =>
        this.issueAt(
          issue.path.filter((key): key is string | number => typeof key !== 'symbol'),
          issue.message,
        ),
      ),
    };
  }
}
