// Interactive desktop account flows always use official production services.
// Keep this before the dynamic official-core import, regardless of launcher env.
process.env.NODE_ENV = 'production';
