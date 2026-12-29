import { errorMessage } from './guards';

/**
 * The regex of an `id:<regex>` option value, or what is wrong with it, to
 * follow the option's name in a message.
 */
export function idRegex(
  value: string,
): { regex: RegExp; problem?: undefined } | { problem: string } {
  const source = value.slice('id:'.length);
  if (!value.startsWith('id:') || !source)
    return { problem: 'id: needs a regex, such as id:^([^-]+)' };
  try {
    return { regex: new RegExp(source) };
  } catch (e) {
    return { problem: `${value}: not a valid regex: ${errorMessage(e)}` };
  }
}
