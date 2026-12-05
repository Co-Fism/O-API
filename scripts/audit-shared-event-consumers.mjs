import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';
import * as tsModule from 'typescript';

const ts = tsModule.default ?? tsModule;

function literalString(node) {
  return ts.isStringLiteralLike(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : null;
}

export function buildSharedEventConsumerInventory(sourceFiles) {
  const events = new Map();
  const dynamicEmissions = [];
  const ensure = name => {
    if (!events.has(name)) events.set(name, { eventName: name, producers: [], consumers: [] });
    return events.get(name);
  };

  for (const file of sourceFiles) {
    const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const location = node => {
      const point = source.getLineAndCharacterOfPosition(node.getStart(source));
      return { path: file.path, line: point.line + 1 };
    };

    const visit = node => {
      if (ts.isCallExpression(node)) {
        const expression = node.expression;
        if (ts.isPropertyAccessExpression(expression) &&
            (expression.name.text === 'emit' || expression.name.text === 'emitAsync')) {
          const eventName = node.arguments.length ? literalString(node.arguments[0]) : null;
          if (eventName) {
            ensure(eventName).producers.push({ ...location(node), method: expression.name.text });
          } else {
            dynamicEmissions.push({
              ...location(node),
              method: expression.name.text,
              expression: node.arguments[0]?.getText(source) ?? '<missing-event-name>',
            });
          }
        }
      }

      if (ts.canHaveDecorators(node)) {
        for (const decorator of ts.getDecorators(node) ?? []) {
          if (!ts.isCallExpression(decorator.expression) ||
              !ts.isIdentifier(decorator.expression.expression) ||
              decorator.expression.expression.text !== 'OnEvent') continue;
          const eventName = decorator.expression.arguments.length
            ? literalString(decorator.expression.arguments[0])
            : null;
          if (eventName) ensure(eventName).consumers.push(location(decorator));
          else dynamicEmissions.push({ ...location(decorator), method: 'OnEvent', expression: '<non-literal-event-name>' });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  return {
    generatedAt: new Date().toISOString(),
    eventCount: events.size,
    events: [...events.values()].sort((a, b) => a.eventName.localeCompare(b.eventName)).map(event => ({
      ...event,
      producers: event.producers.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
      consumers: event.consumers.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
      status: event.producers.length && event.consumers.length ? 'CONNECTED'
        : event.producers.length ? 'NO_LOCAL_CONSUMER'
        : 'CONSUMER_WITHOUT_STATIC_PRODUCER',
    })),
    dynamicEmissions: dynamicEmissions.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
  };
}

async function collectSources(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await collectSources(absolute));
    else if (entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) {
      result.push({ path: relative(process.cwd(), absolute).replaceAll('\\', '/'), content: await readFile(absolute, 'utf8') });
    }
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const root = resolve(process.argv[2] ?? 'src');
  const inventory = buildSharedEventConsumerInventory(await collectSources(root));
  process.stdout.write(JSON.stringify(inventory, null, 2) + '\n');
}
