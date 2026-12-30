const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/authController');
const { authenticate, enforceTrustedOrigin } = require('../middlewares/auth');

router.post('/auth/login', enforceTrustedOrigin, ctrl.login);
router.get('/auth/me', authenticate, ctrl.me);
router.post('/auth/logout', enforceTrustedOrigin, ctrl.logout);
router.post('/auth/change-password', authenticate, enforceTrustedOrigin, ctrl.changePassword);

module.exports = router;
