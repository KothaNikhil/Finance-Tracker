import { cardActivityOptions, cardPaymentDestinationLabel, findCardOption } from '../card-activity';

const NAMED = 'Axis Bank Flipkart Visa Credit Card ••1234';
const OTHER_NAMED = 'Axis Bank Rewards Credit Card ••1234';
const UNNAMED = 'Axis Credit Card ••1234';

describe('cardActivityOptions', () => {
  it('lists one card for repeated statement names and lets its number match it', () => {
    const options = cardActivityOptions([NAMED, NAMED, null]);

    expect(options).toHaveLength(1);
    expect(findCardOption('axis:1234', options)?.label).toBe(NAMED);
    expect(findCardOption(`account:${NAMED}`, options)?.label).toBe(NAMED);
  });

  it('keeps the same stored key valid when another card with that number appears', () => {
    const [before] = cardActivityOptions([NAMED]);
    const after = cardActivityOptions([NAMED, OTHER_NAMED]);

    expect(after).toHaveLength(2);
    expect(findCardOption(before.key, after)?.label).toBe(NAMED);
    expect(findCardOption('axis:1234', after)).toBeNull();
  });

  it('merges the unnamed statement name into the only named card with that number', () => {
    const options = cardActivityOptions([UNNAMED, NAMED]);

    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({ label: NAMED, statementAccounts: [NAMED, UNNAMED] });
    expect(findCardOption(`account:${UNNAMED}`, options)?.label).toBe(NAMED);
  });

  it('does not guess which named card an unnamed statement belongs to', () => {
    expect(cardActivityOptions([UNNAMED, NAMED, OTHER_NAMED]).map((option) => option.label))
      .toEqual([NAMED, UNNAMED, OTHER_NAMED].sort((a, b) => a.localeCompare(b)));
  });

  it('keeps cards with different numbers apart', () => {
    const options = cardActivityOptions([NAMED, 'Axis Bank Rewards Credit Card ••5678']);

    expect(findCardOption('axis:5678', options)?.label).toBe('Axis Bank Rewards Credit Card ••5678');
    expect(findCardOption('axis:1234', options)?.label).toBe(NAMED);
  });

  it('still names a destination whose statement is not imported', () => {
    expect(cardPaymentDestinationLabel('axis:9999', [])).toBe('Axis Credit Card ••9999');
    expect(cardPaymentDestinationLabel(`account:${NAMED}`, [])).toBe(NAMED);
    expect(cardPaymentDestinationLabel(null, [])).toBeNull();
  });
});
