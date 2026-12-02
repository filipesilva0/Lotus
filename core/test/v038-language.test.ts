import { describe, expect, test } from 'bun:test';
import { LANGUAGE_RULE, onlyAnswerNote, portugueseVariety, replyNotes, varietyNote } from '../../src/chat/language';
import { taskAdd } from '../src/tools/tasks';

describe('0.38: European Portuguese stays European', () => {
  test('the critique message reads as Portugal', () => {
    expect(portugueseVariety('Lembra-me amanhã às 9h de ligar à minha mãe')).toBe('pt-PT');
    expect(portugueseVariety('Estou a fazer o jantar, diz-me quanto sal ponho')).toBe('pt-PT');
    expect(portugueseVariety('Podes ver o meu telemóvel?')).toBe('pt-PT');
  });
  test('Brazilian stays Brazilian', () => {
    expect(portugueseVariety('Me lembra amanhã de ligar pra minha mãe')).toBe('pt-BR');
    expect(portugueseVariety('Você pode ver meu celular?')).toBe('pt-BR');
    expect(portugueseVariety('Estou fazendo o jantar')).toBe('pt-BR');
  });
  test('the computer language breaks a tie, other languages get nothing', () => {
    expect(portugueseVariety('Quero saber o tempo para hoje', 'pt-PT')).toBe('pt-PT');
    expect(portugueseVariety('Quero saber o tempo para hoje', 'pt-BR')).toBe('pt-BR');
    expect(portugueseVariety('Quero saber o tempo para hoje', 'en-US')).toBeNull();
    expect(portugueseVariety('Remind me tomorrow to call my mum')).toBeNull();
    expect(portugueseVariety('¿Puedes recordarme mañana?')).toBeNull();
    expect(portugueseVariety('Hola, ¿cómo estás? Necesito ayuda para mi casa, tu amigo')).toBeNull();
    expect(portugueseVariety('Ciao, come stai? Ho bisogno di aiuto')).toBeNull();
    expect(varietyNote('What time is it?')).toBe('');
  });
  test('the note names Portugal forms and says to name saved things that way', () => {
    const n = varietyNote('Lembra-me de ligar à minha mãe');
    expect(n).toContain('European Portuguese');
    expect(n).toContain('never Brazilian');
    expect(n).toContain('Name anything you save');
  });
  test('the language rule asks for the variety and for saved names in the language', () => {
    expect(LANGUAGE_RULE).toContain('European Portuguese');
    expect(LANGUAGE_RULE).toContain('tasks, reminders, lists');
  });
  test('task titles are asked for in the user\'s language', () => {
    const add = taskAdd as any;
    expect(JSON.stringify(add.parameters)).toContain('language the user wrote in');
  });
});

describe('0.38: "just the number" beats the personality', () => {
  test('asks for only the answer', () => {
    for (const q of ['What is 4 times 5.5? Just the number.', 'only the answer please', 'answer in one word: capital of France?',
      'Quanto é 7x3? Só o número.', 'Dá-me apenas o resultado', 'sem explicações, quanto custa?', 'Solo el número, por favor', 'Juste le chiffre', 'Nur die Zahl bitte', 'no jokes, what time is it in Tokyo?'])
      expect(onlyAnswerNote(q)).toContain('only the answer');
  });
  test('normal questions get no note', () => {
    for (const q of ['Tell me a joke about numbers', 'What is the number of the beast?', 'Explain how compound interest works', 'Qual é a resposta certa e porquê?'])
      expect(onlyAnswerNote(q)).toBe('');
  });
  test('both notes come together', () => {
    expect(replyNotes('Quanto é 7x3? Só o número, diz-me')).toHaveLength(2);
    expect(replyNotes('Hello there')).toHaveLength(0);
  });
});
