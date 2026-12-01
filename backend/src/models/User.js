'use strict';
const db = require('../config/db');

const DEFAULT_AVATARS = [
  '/assets/avatars/avatar-1.svg',
  '/assets/avatars/avatar-2.svg',
  '/assets/avatars/avatar-3.svg',
  '/assets/avatars/avatar-4.svg',
  '/assets/avatars/avatar-5.svg',
  '/assets/avatars/avatar-6.svg',
  '/assets/avatars/avatar-7.svg',
  '/assets/avatars/avatar-8.svg'
];

function pickDefaultAvatar(seed = '') {
  const str = String(seed || '').trim();
  if (!str) return DEFAULT_AVATARS[0];
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return DEFAULT_AVATARS[Math.abs(hash) % DEFAULT_AVATARS.length];
}

class UserModel {
  static findById(id) {
    const users = db.get('users');
    return users.find(u => u.id === id) || null;
  }

  static findByEmail(email) {
    if (!email) return null;
    const users = db.get('users');
    return users.find(u => u.email && u.email.toLowerCase() === email.toLowerCase()) || null;
  }

  static create({ id, username, email, password_hash = null, isPro = false, role = 'Student', avatar = '', aiCredits = 10 }) {
    const resolvedEmail = email ? email.toLowerCase() : '';
    const resolvedUsername = username || resolvedEmail?.split('@')[0] || 'ConnectCV User';
    const newUser = {
      id: id || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      username: resolvedUsername,
      email: resolvedEmail,
      password_hash,
      isPro: !!isPro,
      role: role || 'Student',
      avatar: avatar || pickDefaultAvatar(resolvedEmail || resolvedUsername),
      aiCredits: aiCredits !== undefined ? aiCredits : 10,
      createdAt: new Date().toISOString()
    };
    db.insert('users', newUser);
    return newUser;
  }

  static update(id, updates) {
    return db.update('users', u => u.id === id, updates);
  }

  static findAll() {
    return (db.get('users') || []).map(u => UserModel.toPublicJSON(u));
  }

  static delete(id) {
    return db.delete('users', u => u.id === id);
  }

  static toPublicJSON(user) {
    if (!user) return null;
    const { password_hash, ...publicData } = user;
    return publicData;
  }
}

UserModel.DEFAULT_AVATARS = DEFAULT_AVATARS;
UserModel.pickDefaultAvatar = pickDefaultAvatar;

module.exports = UserModel;
