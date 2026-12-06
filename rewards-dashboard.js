// rewards-dashboard.js - إدارة تبويب المكافآت في لوحة العميل
import { 
    getUserWallet, 
    getWalletLedger,
    submitReport, 
    getUserReports, 
    calculateMembershipLevel, 
    getProProgressInfo,
    SEVERITY_POINTS 
} from './rewards-service.js';
import { ui } from './ui-service.js';

export async function initRewardsDashboard(user) {
    if (!user || !user.id) return;

    // تحميل بيانات المحفظة
    await loadWalletData(user.id);

    // تحميل سجل النقاط (الترحيل 176 — جدول rewards_ledger)
    await loadWalletLedger(user.id);

    // تحميل البلاغات
    await loadUserReports(user.id);

    // ربط نموذج البلاغ الجديد
    bindReportForm(user.id);

    // تحديث النقاط عند التغيير
    subscribeToWalletUpdates(user.id);
}

// ==================== تحميل بيانات المحفظة ====================
async function loadWalletData(userId) {
    try {
        // محفظة null (دالة 175 تعيد null إن لم تُنشأ بعد، أو فشل الـdouble
        // في بيئة الاختبار) لا تُسقط البوابة: أصفار بدل خطأ صفحة.
        const wallet = (await getUserWallet(userId)) || { total_points: 0, available_points: 0, pending_points: 0 };
        
        // حساب مستوى العضوية الحالي بناءً على النقاط الكلية لضمان التزامن
        const currentLevel = calculateMembershipLevel(wallet.total_points || 0);

        // تحديث العناصر في تبويب المكافآت
        if (document.getElementById('rewardsTotalPoints')) {
            document.getElementById('rewardsTotalPoints').textContent = wallet.total_points || 0;
        }
        if (document.getElementById('rewardsAvailablePoints')) {
            document.getElementById('rewardsAvailablePoints').textContent = wallet.available_points || 0;
        }
        if (document.getElementById('rewardsPendingPoints')) {
            document.getElementById('rewardsPendingPoints').textContent = wallet.pending_points || 0;
        }
        if (document.getElementById('rewardsMemberLevel')) {
            document.getElementById('rewardsMemberLevel').textContent = currentLevel;
        }

        // تحديث الرصيد في شريط التنقل (Navbar) لضمان التزامن
        if (document.getElementById('pointsCount')) {
            document.getElementById('pointsCount').textContent = wallet.total_points || 0;
        }
        if (document.getElementById('pointsTooltip')) {
            document.getElementById('pointsTooltip').textContent = (wallet.total_points || 0) + ' نقطة';
        }

        // تحديث معلومات Pro
        updateProBadgeInfo(wallet);

        // تحديث شريط التقدم (يشمل النقاط الكلية + المعلقة لبيان التقدم)
        updateProProgressBar(wallet.total_points + (wallet.pending_points || 0));

    } catch (error) {
        console.error('خطأ في تحميل بيانات المحفظة:', error);
    }
}

// ==================== تحديث معلومات شارة Pro ====================
function updateProBadgeInfo(wallet) {
    const proBadgeInfo = document.getElementById('proBadgeInfo');
    if (!proBadgeInfo) return;
    
    if (wallet.is_pro || (wallet.total_points >= 1000)) {
        proBadgeInfo.style.display = 'flex';
    } else {
        proBadgeInfo.style.display = 'none';
    }
}

// ==================== تحديث شريط التقدم نحو Pro ====================
function updateProProgressBar(totalPoints) {
    const proInfo = getProProgressInfo(totalPoints);
    
    if (document.getElementById('currentProPoints')) {
        document.getElementById('currentProPoints').textContent = proInfo.currentPoints;
    }
    if (document.getElementById('proProgressBar')) {
        document.getElementById('proProgressBar').style.width = proInfo.progressPercentage + '%';
    }
}

// ==================== تحميل سجل النقاط (الترحيل 176) ====================
// قبل تطبيق 176 لا يوجد جدول rewards_ledger أصلًا: الخطأ PGRST205/42P01
// يُترجم إلى ملاحظة محايدة «غير متاح بعد» — لا تاريخ مزيّف ولا خطأ مخيف.
// أي خطأ آخر (شبكة/صلاحية) يُعرض كرسالة خطأ عادية.
export function isLedgerUnavailable(error) {
    if (!error) return false;
    if (error.code === 'PGRST205' || error.code === '42P01') return true;
    return /does not exist|not found|PGRST205|42P01/i.test(error.message || '');
}

async function loadWalletLedger(userId) {
    const container = document.getElementById('walletLedgerContainer');
    if (!container) return;
    try {
        const entries = await getWalletLedger(userId);
        if (!entries.length) {
            container.innerHTML = '<p class="empty-state">لا توجد حركات نقاط بعد — أول منح أو خصم سيظهر هنا.</p>';
            return;
        }
        container.innerHTML = entries.map(entry => {
            const amount = Number(entry.amount) || 0;
            const sign = amount > 0 ? '+' : '';
            const color = amount > 0 ? 'var(--color-success)' : 'var(--color-danger)';
            const createdDate = new Date(entry.created_at).toLocaleDateString('ar-EG');
            return `
                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; background: var(--color-muted); padding: 0.85rem 1rem; border-radius: 0.5rem; margin-bottom: 0.75rem;">
                    <div>
                        <div style="font-weight: 600; color: var(--color-text);">${entry.reason || ''}</div>
                        <div style="font-size: 0.8rem; color: var(--color-text-secondary); margin-top: 0.2rem;">${createdDate} · الرصيد بعده: ${entry.balance_after} نقطة</div>
                    </div>
                    <span style="font-weight: 800; color: ${color}; white-space: nowrap;">${sign}${amount} نقطة</span>
                </div>
            `;
        }).join('');
    } catch (error) {
        if (isLedgerUnavailable(error)) {
            container.innerHTML = '<p class="empty-state">سجل النقاط غير متاح بعد — سيظهر هنا فور تفعيله.</p>';
            return;
        }
        console.error('خطأ في تحميل سجل النقاط:', error);
        container.innerHTML = '<p class="empty-state">تعذّر تحميل سجل النقاط — حاول لاحقًا.</p>';
    }
}

// ==================== تحميل البلاغات ====================
async function loadUserReports(userId) {
    try {
        const reports = await getUserReports(userId);
        const container = document.getElementById('reportsListContainer');
        if (!container) return;

        if (reports.length === 0) {
            container.innerHTML = '<p class="empty-state">لا توجد بلاغات حتى الآن</p>';
            return;
        }

        container.innerHTML = reports.map(report => {
            const statusClass = `status-${report.status}`;
            const statusText = {
                'pending': 'قيد المراجعة',
                'approved': 'موافق عليه',
                'rejected': 'مرفوض'
            }[report.status] || report.status;

            const createdDate = new Date(report.created_at).toLocaleDateString('ar-EG');

            return `
                <div style="background: var(--color-muted); padding: 1rem; border-radius: 0.5rem; margin-bottom: 1rem; border-right: 4px solid ${getStatusColor(report.status)};">
                    <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 0.5rem;">
                        <div>
                            <h4 style="margin: 0; color: var(--color-text);">${report.title}</h4>
                            <p style="margin: 0.25rem 0 0 0; font-size: 0.85rem; color: var(--color-text-secondary);">
                                ${report.problem_type} • درجة الخطورة: ${report.severity}
                            </p>
                        </div>
                        <span class="status-badge ${statusClass}" style="white-space: nowrap;">${statusText}</span>
                    </div>
                    <p style="margin: 0.5rem 0 0 0; font-size: 0.85rem; color: var(--color-text-secondary);">
                        ${report.description.substring(0, 100)}${report.description.length > 100 ? '...' : ''}
                    </p>
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 0.75rem; font-size: 0.85rem;">
                        <span style="color: var(--color-text-secondary);">${createdDate}</span>
                        <div style="display: flex; gap: 0.5rem; align-items: center;">
                            <span style="color: var(--color-accent); font-weight: 600;">
                                ${report.actual_points || report.estimated_points} نقطة
                            </span>
                            ${report.status === 'rejected' && report.rejection_reason ? `
                                <span style="color: var(--color-danger); font-size: 0.75rem;">السبب: ${report.rejection_reason}</span>
                            ` : ''}
                        </div>
                    </div>
                </div>
            `;
        }).join('');

    } catch (error) {
        console.error('خطأ في تحميل البلاغات:', error);
    }
}

// ==================== ربط نموذج البلاغ الجديد ====================
function bindReportForm(userId) {
    const form = document.getElementById('newReportForm');
    if (!form) return;

    // تحديث النقاط المتوقعة عند تغيير درجة الخطورة
    const severitySelect = document.getElementById('reportSeverity');
    if (severitySelect) {
        severitySelect.addEventListener('change', (e) => {
            const severity = e.target.value;
            const points = SEVERITY_POINTS[severity] || 0;
            const pointsDisplay = document.getElementById('estimatedReportPoints');
            if (pointsDisplay) {
                pointsDisplay.textContent = points + ' نقطة';
            }
        });
    }

    // معالجة إرسال النموذج
    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const problemType = document.getElementById('reportProblemType').value;
        const severity = document.getElementById('reportSeverity').value;
        const title = document.getElementById('reportTitle').value;
        const description = document.getElementById('reportDescription').value;

        if (!problemType || !severity || !title || !description) {
            alert('يرجى ملء جميع الحقول المطلوبة');
            return;
        }

        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;

        try {
            await submitReport(userId, {
                problemType,
                severity,
                title,
                description
            });

            // إعادة تحميل البيانات
            await loadWalletData(userId);
            await loadUserReports(userId);

            // إعادة تعيين النموذج
            form.reset();
            const pointsDisplay = document.getElementById('estimatedReportPoints');
            if (pointsDisplay) {
                pointsDisplay.textContent = '0 نقطة';
            }

            // إظهار رسالة نجاح
            showNotification('تم إرسال البلاغ بنجاح! سيتم مراجعته قريباً.', 'success');

        } catch (error) {
            console.error('خطأ في إرسال البلاغ:', error);
            showNotification('حدث خطأ في إرسال البلاغ. يرجى المحاولة مرة أخرى.', 'error');
        } finally {
            btn.disabled = false;
        }
    });
}

// ==================== الاستماع لتحديثات المحفظة ====================
function subscribeToWalletUpdates(userId) {
    // هذا سيتم تنفيذه من خلال Supabase Real-time
    // في الملف الرئيسي للـ customer-dashboard.js
}

// ==================== دالة مساعدة للحصول على لون الحالة ====================
function getStatusColor(status) {
    const colors = {
        'pending': '#fbbf24',
        'approved': '#4ade80',
        'rejected': '#f87171'
    };
    return colors[status] || '#999';
}

// ==================== دالة الإشعار ====================
// تستخدم طبقة التنبيهات المشتركة (ui-service) بدل تنبيه خاص بهذه الوحدة،
// عشان كل رسائل لوحة العميل يكون شكلها وسلوكها واحد.
function showNotification(message, type = 'info') {
    ui.showToast(message, type);
}

export default {
    initRewardsDashboard,
    loadWalletData,
    loadWalletLedger,
    loadUserReports,
    updateProBadgeInfo,
    updateProProgressBar
};
