'use strict';
const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { optionalAuth } = require('../middlewares/authMiddleware');
const {
  generateProjectFromGitHub,
  importFromCv,
  runPortfolioAgentCommand
} = require('../services/portfolioAgentService');

const VALID_TEMPLATES = new Set([
  'bento',
  'magic',
  'timeline',
  'sidebar',
  'spotlight',
  'strata',
  'showcase',
  'notion',
  'dribbble',
  'editorial',
  'contra',
  'spatial',
  'aurora3d',
  'cybergrid',
  'galaxy3d',
  'orb3d'
]);

function normalizeTemplate(tpl) {
  const key = String(tpl || '').trim().toLowerCase();
  return VALID_TEMPLATES.has(key) ? key : 'bento';
}

function normalizeSubdomain(str) {
  if (!str) return '';
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * @route   GET /api/portfolios
 * @desc    Lấy danh sách dự án cho Visual Portfolio Showcase (Waterfall Grid)
 */
router.get('/', optionalAuth, (req, res) => {
  try {
    const list = db.get('portfolios') || [];
    return res.json({
      success: true,
      count: list.length,
      portfolios: list
    });
  } catch (error) {
    console.error('Lỗi GET /api/portfolios:', error);
    return res.status(500).json({ success: false, message: 'Lỗi tải danh sách portfolio.' });
  }
});

/**
 * @route   POST /api/portfolios/ai-agent/from-github
 * @desc    AI Agent tự đọc GitHub repo URL và sinh thông tin dự án (title, description, tags, demoUrl, image)
 */
router.post('/ai-agent/from-github', optionalAuth, async (req, res) => {
  try {
    const { repoUrl } = req.body || {};
    const result = await generateProjectFromGitHub(repoUrl);
    return res.json({
      success: true,
      project: result.project,
      meta: {
        fullName: result.meta.fullName,
        stars: result.meta.stars,
        primaryLanguage: result.meta.primaryLanguage
      },
      usedAi: result.usedAi
    });
  } catch (error) {
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Không thể phân tích repository GitHub.'
    });
  }
});

/**
 * @route   POST /api/portfolios/ai-agent/from-cv
 * @desc    AI Agent lấy thông tin từ dữ liệu CV / file CV (PDF, DOCX, TXT, JSON) đưa vào Portfolio
 */
router.post('/ai-agent/from-cv', optionalAuth, async (req, res) => {
  try {
    const { cvData, cvText, fileBase64, fileMimeType, fileName, useAi } = req.body || {};
    const result = await importFromCv({
      cvData,
      cvText,
      fileBase64,
      fileMimeType,
      fileName,
      useAi: useAi !== false
    });
    return res.json({
      success: true,
      extracted: result.extracted,
      usedAi: result.usedAi,
      sourceType: result.sourceType
    });
  } catch (error) {
    const status = error.status || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Không thể trích xuất dữ liệu từ CV.'
    });
  }
});

/**
 * @route   POST /api/portfolios/ai-agent/command
 * @desc    AI Agent nhận lệnh tự nhiên để tự động điền hoặc tối ưu nội dung Portfolio
 */
router.post('/ai-agent/command', optionalAuth, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const { instruction, currentPortfolio, cvData, history } = req.body || {};
    const result = await runPortfolioAgentCommand({
      instruction,
      currentPortfolio,
      cvData,
      history
    });
    return res.json({
      success: true,
      ...(result.mode ? { mode: result.mode } : {}),
      reply: result.reply,
      patch: result.patch,
      appliedSections: result.appliedSections,
      needsCvFile: Boolean(result.needsCvFile),
      usedAi: result.usedAi
    });
  } catch (error) {
    const status = [400, 413, 429].includes(error?.status) ? error.status : 500;
    return res.status(status).json({
      success: false,
      message: status < 500 ? (error.message || 'Yêu cầu không hợp lệ.') : 'AI Agent không thể xử lý yêu cầu lúc này.'
    });
  }
});

/**
 * @route   GET /api/portfolios/by-subdomain/:subdomain
 * @desc    Lấy toàn bộ cấu hình mẫu, hồ sơ cá nhân, kinh nghiệm, học vấn và dự án theo Subdomain public
 */
router.get('/by-subdomain/:subdomain', optionalAuth, (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const subdomain = normalizeSubdomain(req.params.subdomain);
    const pages = db.get('portfolioPages') || [];
    const savedPage = pages.find(p => normalizeSubdomain(p.subdomain || p.id) === subdomain);

    if (savedPage) {
      return res.json({
        success: true,
        hasCustomPage: true,
        subdomain,
        template: normalizeTemplate(savedPage.template),
        ownerId: savedPage.ownerId || null,
        profile: savedPage.profile || null,
        projects: Array.isArray(savedPage.projects) ? savedPage.projects : [],
        experiences: Array.isArray(savedPage.experiences) ? savedPage.experiences : [],
        educations: Array.isArray(savedPage.educations) ? savedPage.educations : [],
        updatedAt: savedPage.updatedAt || null
      });
    }

    const allPortfolios = db.get('portfolios') || [];
    const allCandidates = db.get('candidates') || [];
    const allUsers = db.get('users') || [];

    // Tìm dự án khớp subdomain
    const userProjects = allPortfolios.filter(p => normalizeSubdomain(p.subdomain) === subdomain);

    // Tìm user thật khớp subdomain
    const matchedUser = allUsers.find(u =>
      (u.subdomain && normalizeSubdomain(u.subdomain) === subdomain) ||
      (u.fullName && normalizeSubdomain(u.fullName) === subdomain) ||
      (u.username && normalizeSubdomain(u.username) === subdomain)
    );

    // Tìm candidate tương ứng nếu có
    const candidate = allCandidates.find(c =>
      (c.subdomain && normalizeSubdomain(c.subdomain) === subdomain) ||
      (c.name && normalizeSubdomain(c.name) === subdomain)
    );

    const firstProject = userProjects[0];
    let profile = null;

    if (matchedUser) {
      profile = {
        subdomain,
        name: matchedUser.fullName || matchedUser.username || subdomain,
        role: matchedUser.title || 'Ứng viên / Chuyên viên',
        avatar: matchedUser.avatar || '/assets/default-avatar.svg',
        bio: matchedUser.bio || '',
        skills: Array.isArray(matchedUser.skills) ? matchedUser.skills : [],
        githubUsername: matchedUser.github || '',
        location: matchedUser.location || 'Việt Nam',
        email: matchedUser.email || '',
        phone: matchedUser.phone || '',
        socials: {
          linkedin: matchedUser.linkedin || '',
          facebook: matchedUser.facebook || '',
          blog: matchedUser.website || matchedUser.blog || '',
          github: matchedUser.github ? `https://github.com/${matchedUser.github.replace(/^https?:\/\/github\.com\//i, '')}` : '',
          twitter: matchedUser.twitter || '',
          phone: matchedUser.phone || ''
        },
        publicUrl: `https://connectcv.id.vn/p/${subdomain}`
      };
    } else if (firstProject || candidate) {
      const authorName = firstProject ? firstProject.author : candidate.name;
      const authorRole = firstProject ? firstProject.authorRole : (candidate.role || 'Chuyên viên Freelancer');
      const authorAvatar = firstProject ? firstProject.authorAvatar : (candidate.avatar || '/assets/default-avatar.svg');
      profile = {
        subdomain,
        name: authorName,
        role: authorRole,
        avatar: authorAvatar,
        bio: candidate ? (candidate.bio || '') : (firstProject ? firstProject.description : ''),
        skills: candidate ? (candidate.skills || []) : (firstProject ? (firstProject.tags || []) : []),
        githubUsername: candidate?.githubUsername || candidate?.github || firstProject?.githubUsername || '',
        location: candidate?.location || 'Việt Nam',
        email: candidate?.email || '',
        phone: candidate?.phone || '',
        rating: candidate ? candidate.rating : 4.9,
        experienceYears: candidate ? candidate.experienceYears : 3,
        verified: true,
        publicUrl: `https://connectcv.id.vn/p/${subdomain}`
      };
    }

    const projects = userProjects.length > 0
      ? userProjects
      : (subdomain === 'tuan-nguyen' ? allPortfolios.slice(0, 2) : []);

    return res.json({
      success: true,
      hasCustomPage: false,
      subdomain,
      template: normalizeTemplate(matchedUser?.portfolioTemplate || 'bento'),
      ownerId: matchedUser?.id || null,
      profile,
      projects,
      experiences: [],
      educations: []
    });
  } catch (error) {
    console.error('Lỗi GET /api/portfolios/by-subdomain:', error);
    return res.status(500).json({ success: false, message: 'Lỗi truy xuất public portfolio theo subdomain.' });
  }
});

/**
 * @route   PUT/POST /api/portfolios/by-subdomain/:subdomain
 * @desc    Lưu mẫu giao diện & toàn bộ nội dung Portfolio lên Server để link public luôn đồng bộ
 */
function upsertPortfolioPageHandler(req, res) {
  try {
    if (req.user && (req.user.role === 'HR' || req.user.role === 'Employer')) {
      return res.status(403).json({
        success: false,
        message: 'Tài khoản Nhà tuyển dụng / Doanh nghiệp không thể chỉnh sửa Portfolio ứng viên.'
      });
    }

    const cleanSubdomain = normalizeSubdomain(req.params.subdomain);
    if (!cleanSubdomain) {
      return res.status(400).json({ success: false, message: 'Subdomain không hợp lệ.' });
    }

    const pages = db.get('portfolioPages') || [];
    let existing = pages.find(p => normalizeSubdomain(p.subdomain || p.id) === cleanSubdomain);

    const prevSub = normalizeSubdomain(req.body?.previousSubdomain);
    const prevPage = (!existing && prevSub && prevSub !== cleanSubdomain)
      ? pages.find(p => normalizeSubdomain(p.subdomain || p.id) === prevSub)
      : null;

    const basePage = existing || prevPage || {};
    const requestOwnerId = req.user?.id || req.body?.ownerId || null;

    if (
      basePage.ownerId &&
      req.user &&
      req.user.id &&
      basePage.ownerId !== req.user.id &&
      req.user.role !== 'Admin'
    ) {
      return res.status(403).json({
        success: false,
        message: 'Bạn không có quyền chỉnh sửa trang Portfolio của người dùng khác.'
      });
    }

    const body = req.body || {};
    const nextTemplate = body.template !== undefined
      ? normalizeTemplate(body.template)
      : normalizeTemplate(basePage.template || 'bento');

    const nextProfile = body.profile !== undefined
      ? { ...(basePage.profile || {}), ...body.profile, subdomain: cleanSubdomain }
      : (basePage.profile ? { ...basePage.profile, subdomain: cleanSubdomain } : null);

    const nextProjects = Array.isArray(body.projects)
      ? body.projects
      : (Array.isArray(basePage.projects) ? basePage.projects : []);

    const nextExperiences = Array.isArray(body.experiences)
      ? body.experiences
      : (Array.isArray(basePage.experiences) ? basePage.experiences : []);

    const nextEducations = Array.isArray(body.educations)
      ? body.educations
      : (Array.isArray(basePage.educations) ? basePage.educations : []);

    const nextItem = {
      id: cleanSubdomain,
      subdomain: cleanSubdomain,
      ownerId: basePage.ownerId || requestOwnerId || null,
      template: nextTemplate,
      profile: nextProfile,
      projects: nextProjects,
      experiences: nextExperiences,
      educations: nextEducations,
      updatedAt: new Date().toISOString()
    };

    if (existing) {
      db.update('portfolioPages', p => normalizeSubdomain(p.subdomain || p.id) === cleanSubdomain, nextItem);
    } else {
      db.insert('portfolioPages', nextItem);
    }

    // Đồng bộ sang user record nếu tìm thấy user
    const targetUserId = nextItem.ownerId;
    if (targetUserId) {
      db.update('users', u => u.id === targetUserId, {
        subdomain: cleanSubdomain,
        portfolioTemplate: nextTemplate,
        portfolioCreated: true,
        ...(nextProfile?.name ? { fullName: nextProfile.name } : {}),
        ...(nextProfile?.role ? { title: nextProfile.role } : {}),
        ...(nextProfile?.bio !== undefined ? { bio: nextProfile.bio } : {}),
        ...(nextProfile?.avatar ? { avatar: nextProfile.avatar } : {}),
        ...(Array.isArray(nextProfile?.skills) ? { skills: nextProfile.skills } : {})
      });
    }

    return res.json({
      success: true,
      message: 'Đã lưu và đồng bộ trang Portfolio công khai.',
      subdomain: cleanSubdomain,
      publicUrl: `/p/${cleanSubdomain}`,
      template: nextItem.template,
      ownerId: nextItem.ownerId,
      profile: nextItem.profile,
      projects: nextItem.projects,
      experiences: nextItem.experiences,
      educations: nextItem.educations,
      updatedAt: nextItem.updatedAt
    });
  } catch (error) {
    console.error('Lỗi PUT /api/portfolios/by-subdomain:', error);
    return res.status(500).json({ success: false, message: 'Lỗi lưu cấu hình Portfolio công khai.' });
  }
}

router.put('/by-subdomain/:subdomain', optionalAuth, upsertPortfolioPageHandler);
router.post('/by-subdomain/:subdomain', optionalAuth, upsertPortfolioPageHandler);

/**
 * @route   GET /api/portfolios/my
 * @desc    Lấy danh sách dự án portfolio của chính ứng viên hiện tại
 */
router.get('/my', optionalAuth, (req, res) => {
  try {
    const list = db.get('portfolios') || [];
    const userId = req.user?.id || req.query.userId;
    const username = req.user?.username || req.query.username;
    const subdomain = req.user?.subdomain || req.query.subdomain;
    const author = req.query.author;

    let userPortfolios = [];
    if (userId || username || subdomain || author) {
      userPortfolios = list.filter(p => 
        (userId && p.authorId === userId) ||
        (author && p.author && p.author.toLowerCase().includes(author.toLowerCase())) ||
        (username && p.author && p.author.toLowerCase() === username.toLowerCase()) ||
        (subdomain && p.subdomain && p.subdomain.toLowerCase() === subdomain.toLowerCase())
      );
    }
    // Nếu chưa có dự án cá nhân, trả về rỗng để hiển thị empty state
    return res.json({
      success: true,
      count: userPortfolios.length,
      portfolios: userPortfolios
    });
  } catch (error) {
    console.error('Lỗi GET /api/portfolios/my:', error);
    return res.status(500).json({ success: false, message: 'Lỗi tải portfolio cá nhân.' });
  }
});

/**
 * @route   GET /api/portfolios/:id
 * @desc    Xem chi tiết dự án trong Modal hoặc trang tĩnh riêng biệt
 */
router.get('/:id', optionalAuth, (req, res) => {
  try {
    const list = db.get('portfolios') || [];
    const item = list.find(p => p.id === req.params.id);

    if (!item) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy dự án portfolio.' });
    }

    return res.json({
      success: true,
      portfolio: item
    });
  } catch (error) {
    console.error('Lỗi GET /api/portfolios/:id:', error);
    return res.status(500).json({ success: false, message: 'Lỗi tải chi tiết portfolio.' });
  }
});

/**
 * @route   POST /api/portfolios
 * @desc    Tạo hoặc thêm dự án mới vào Portfolio kèm Subdomain Public
 */
router.post('/', optionalAuth, (req, res) => {
  try {
    // Phân quyền RBAC: Nhà tuyển dụng KHÔNG được tạo portfolio ứng viên
    if (req.user && (req.user.role === 'HR' || req.user.role === 'Employer')) {
      return res.status(403).json({
        success: false,
        message: 'Tài khoản Nhà tuyển dụng / Doanh nghiệp không thể tạo Portfolio ứng viên. Vui lòng sử dụng tài khoản Ứng viên / Freelancer.'
      });
    }

    const { 
      title, 
      subdomain, 
      author, 
      authorRole, 
      authorAvatar, 
      image, 
      tags, 
      budget, 
      duration, 
      description,
      githubUrl,
      demoUrl,
      githubUsername
    } = req.body;

    if (!title || !image) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp tiêu đề và ảnh bìa dự án.'
      });
    }

    // Chuẩn hóa subdomain (VD: "an-nguyen")
    const cleanSubdomain = (subdomain || (author ? author.toLowerCase().replace(/[^a-z0-9]/g, '-') : 'creator'))
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '')
      .replace(/-+/g, '-');

    const newPortfolio = {
      id: `pf_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      title,
      subdomain: cleanSubdomain,
      author: author || (req.user && req.user.username) || 'ConnectCV Creator',
      authorAvatar: authorAvatar || (req.user && req.user.avatar) || 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=face',
      authorRole: authorRole || (req.user && req.user.title) || 'Product Designer & Freelancer',
      authorId: req.user ? req.user.id : `usr_${Date.now()}`,
      image,
      tags: Array.isArray(tags) ? tags : (tags ? tags.split(',').map(t => t.trim()) : ['Design', 'UI/UX']),
      budget: budget || '$2,000 USD',
      duration: duration || '3 tuần',
      likes: 1,
      description: description || 'Dự án hoàn thiện chuyên nghiệp, minh họa năng lực thiết kế thực chiến.',
      githubUrl: githubUrl || '',
      demoUrl: demoUrl || '',
      githubUsername: githubUsername || '',
      createdAt: new Date().toISOString()
    };

    db.insert('portfolios', newPortfolio);

    return res.status(201).json({
      success: true,
      message: 'Tạo dự án và thiết lập subdomain công khai thành công.',
      subdomain: cleanSubdomain,
      publicUrl: `/p/${cleanSubdomain}`,
      portfolio: newPortfolio
    });
  } catch (error) {
    console.error('Lỗi POST /api/portfolios:', error);
    return res.status(500).json({ success: false, message: 'Lỗi thêm dự án vào portfolio.' });
  }
});

/**
 * @route   DELETE /api/portfolios/:id
 * @desc    Xóa một dự án khỏi portfolio
 */
router.delete('/:id', optionalAuth, (req, res) => {
  try {
    const list = db.get('portfolios') || [];
    const index = list.findIndex(p => p.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy dự án portfolio.' });
    }
    list.splice(index, 1);
    db.saveData();
    return res.json({ success: true, message: 'Đã xóa dự án portfolio thành công.' });
  } catch (error) {
    console.error('Lỗi DELETE /api/portfolios/:id:', error);
    return res.status(500).json({ success: false, message: 'Lỗi xóa dự án.' });
  }
});

/**
 * @route   POST /api/portfolios/:id/like
 * @desc    Tăng hoặc giảm lượt thích sản phẩm
 */
router.post('/:id/like', optionalAuth, (req, res) => {
  try {
    const list = db.get('portfolios') || [];
    const item = list.find(p => p.id === req.params.id);
    if (!item) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy sản phẩm.' });
    }
    const delta = req.body.delta !== undefined ? Number(req.body.delta) : 1;
    item.likes = Math.max(0, (item.likes || 0) + delta);
    db.saveData();
    return res.json({ success: true, likes: item.likes });
  } catch (error) {
    console.error('Lỗi POST /api/portfolios/:id/like:', error);
    return res.status(500).json({ success: false, message: 'Lỗi cập nhật lượt thích.' });
  }
});

/**
 * @route   POST /api/portfolios/:id/comment
 * @desc    Thêm bình luận vào sản phẩm trong cộng đồng
 */
router.post('/:id/comment', optionalAuth, (req, res) => {
  try {
    const list = db.get('portfolios') || [];
    const item = list.find(p => p.id === req.params.id);
    if (!item) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy sản phẩm.' });
    }
    const content = (req.body.content || '').trim();
    if (!content) {
      return res.status(400).json({ success: false, message: 'Nội dung bình luận không được để trống.' });
    }
    const author = req.body.author || req.user?.username || 'Thành viên ConnectCV';
    const avatar = req.body.avatar || req.user?.avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=60&h=60&fit=crop';
    if (!Array.isArray(item.comments)) {
      item.comments = [];
    }
    const newComment = {
      id: `cmt_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      author,
      avatar,
      content,
      createdAt: new Date().toISOString()
    };
    item.comments.push(newComment);
    db.saveData();
    return res.status(201).json({ success: true, comment: newComment, comments: item.comments });
  } catch (error) {
    console.error('Lỗi POST /api/portfolios/:id/comment:', error);
    return res.status(500).json({ success: false, message: 'Lỗi gửi bình luận.' });
  }
});

module.exports = router;
