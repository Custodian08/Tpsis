import { Transform } from 'class-transformer';
import { ValidateBy } from 'class-validator';

export function QueryInteger(label: string, min: number, max: number): PropertyDecorator {
  const convert = Transform(({ value }) => {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return value;
    return Number(value);
  });
  const validate = ValidateBy({
    name: 'queryInteger',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max,
      defaultMessage: () => `${label}: укажите целое число от ${min} до ${max}.`,
    },
  });
  return (target, key) => {
    convert(target, key);
    validate(target, key);
  };
}
